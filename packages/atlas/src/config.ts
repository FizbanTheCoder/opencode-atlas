import path from "node:path";
import { pathToFileURL } from "node:url";
import { access, readFile } from "node:fs/promises";
import type { IssueSeverity } from "./core/model.js";

/** Per-rule override of the default lint severity; "off" drops the issue entirely. */
export type LintSeverityOverride = IssueSeverity | "off";

export interface AtlasLintConfig {
  /** Rule id → severity override, e.g. `{ "orphan-skill": "info", "skill-shared-across-groups": "off" }`. */
  severity: Record<string, LintSeverityOverride>;
}

/**
 * Defaults derived from docs/conventions.md §7. Everything here is overridable via `--config atlas.config.{ts,js,mjs,json}`.
 */
export interface AtlasGlobs {
  agents: string[];
  skills: string[];
  commands: string[];
  plugins: string[];
  scripts: string[];
  tools: string[];
  config: string[];
  instructions: string[];
  ignore: string[];
}

export interface AtlasConfig {
  globs: AtlasGlobs;
  /** Skill names that are also ordinary words; a backticked mention only counts when the line also contains "skill". */
  skillNameStopwords: string[];
  /**
   * Regex sources (RegExp-compatible strings). An `@mention` matching any of them is not treated as
   * an agent reference — for example the Gherkin tag families a BDD repo documents in prose
   * (`@tc-001`, `@issue-470`), which are shaped exactly like an unknown agent name and would
   * otherwise be reported as dangling agents. Matches are case-insensitive.
   *
   * Leaving this empty keeps the `unresolved-reference` rule fully active; populate it only with
   * naming conventions the project actually documents, never to hide real problems.
   */
  agentMentionIgnorePatterns: string[];
  /** Regexes (source strings) that classify a referenced path as a state file. */
  statePathPatterns: string[];
  /** Explicit group assignment: group name -> node names (agents, skills, commands). Overrides the prefix heuristic. */
  groups: Record<string, string[]>;
  /** Minimum number of nodes sharing a dash-prefix before it becomes a group. */
  minGroupSize: number;
  /** Frontmatter fields documented by OpenCode; anything else is reported in meta.nonStandardFields. */
  knownFields: { agent: string[]; skill: string[]; command: string[] };
  /** Lint tuning (decision D-4): every rule keeps its default severity unless overridden here. */
  lint: AtlasLintConfig;
}

export const DEFAULT_CONFIG: AtlasConfig = {
  globs: {
    agents: [".opencode/agents/**/*.md", ".opencode/agent/**/*.md"],
    skills: [".opencode/skills/*/SKILL.md", ".opencode/skill/*/SKILL.md"],
    commands: [".opencode/commands/*.md", ".opencode/command/*.md"],
    plugins: [".opencode/plugins/*.{js,ts,mjs,cjs}", ".opencode/plugin/*.{js,ts,mjs,cjs}"],
    scripts: [
      ".opencode/scripts/**/*.{js,cjs,mjs,ts,sh,ps1,py}",
      ".opencode/skills/*/scripts/**/*.{js,cjs,mjs,ts,sh,ps1,py}",
      ".opencode/skill/*/scripts/**/*.{js,cjs,mjs,ts,sh,ps1,py}",
    ],
    tools: [".opencode/tools/*.{js,ts,mjs,cjs}", ".opencode/tool/*.{js,ts,mjs,cjs}"],
    config: ["opencode.jsonc", "opencode.json"],
    instructions: ["AGENTS.md"],
    ignore: ["**/node_modules/**", "**/package-lock.json", "**/bun.lock", "**/.git/**"],
  },
  skillNameStopwords: ["migration", "caveman", "brainstorming", "debugging", "planning", "review", "test", "build"],
  agentMentionIgnorePatterns: [],
  statePathPatterns: [
    "\\.state$",
    "-state\\.json$",
    "(^|/)state(/|$)",
    "(^|/)checkpoint\\.json$",
    "(^|/)progress\\.(log|json)$",
    "(^|/)\\.[a-z0-9-]+-version$",
  ],
  groups: {},
  minGroupSize: 2,
  knownFields: {
    agent: ["description", "mode", "model", "temperature", "top_p", "prompt", "permission", "hidden", "disable", "steps", "color", "tools", "name"],
    skill: ["name", "description", "license", "compatibility", "metadata"],
    command: ["description", "agent", "model", "subtask", "template"],
  },
  lint: { severity: {} },
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

export type AtlasConfigInput = DeepPartial<AtlasConfig>;

export function mergeConfig(base: AtlasConfig, override: AtlasConfigInput | undefined): AtlasConfig {
  if (!override) return base;
  return {
    globs: { ...base.globs, ...(override.globs ?? {}) } as AtlasGlobs,
    skillNameStopwords: override.skillNameStopwords ?? base.skillNameStopwords,
    agentMentionIgnorePatterns: override.agentMentionIgnorePatterns ?? base.agentMentionIgnorePatterns,
    statePathPatterns: override.statePathPatterns ?? base.statePathPatterns,
    groups: {
      ...base.groups,
      ...Object.fromEntries(Object.entries(override.groups ?? {}).filter((e): e is [string, string[]] => Array.isArray(e[1]))),
    },
    minGroupSize: override.minGroupSize ?? base.minGroupSize,
    knownFields: { ...base.knownFields, ...(override.knownFields ?? {}) } as AtlasConfig["knownFields"],
    lint: {
      severity: {
        ...base.lint.severity,
        ...Object.fromEntries(Object.entries(override.lint?.severity ?? {}).filter((e): e is [string, LintSeverityOverride] => typeof e[1] === "string")),
      },
    },
  };
}

const CONFIG_CANDIDATES = ["atlas.config.ts", "atlas.config.mts", "atlas.config.js", "atlas.config.mjs", "atlas.config.json"];

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads `--config` (or an atlas.config.* found in the scanned project) and merges it over the defaults.
 * .ts configs work because the CLI runs under tsx; the built binary accepts .js/.mjs/.json.
 */
export async function loadConfig(projectRoot: string, explicitPath?: string): Promise<AtlasConfig> {
  let file: string | undefined = explicitPath ? path.resolve(explicitPath) : undefined;
  if (!file) {
    for (const candidate of CONFIG_CANDIDATES) {
      const p = path.join(projectRoot, candidate);
      if (await exists(p)) {
        file = p;
        break;
      }
    }
  }
  if (!file) return DEFAULT_CONFIG;
  if (!(await exists(file))) throw new Error(`atlas config not found: ${file}`);

  let input: AtlasConfigInput;
  if (file.endsWith(".json")) {
    input = JSON.parse(await readFile(file, "utf8")) as AtlasConfigInput;
  } else {
    // The config file is user code loaded at run time: bundlers (Next/webpack in the dashboard, Turbopack, Vite) must leave this
    // import() alone — turned into a module lookup it failed with "Cannot find module 'file:///…/atlas.config.mjs'" (S18).
    const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ pathToFileURL(file).href)) as { default?: AtlasConfigInput; config?: AtlasConfigInput };
    input = mod.default ?? mod.config ?? (mod as AtlasConfigInput);
  }
  return mergeConfig(DEFAULT_CONFIG, input);
}
