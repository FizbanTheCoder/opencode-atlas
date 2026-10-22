import type { EdgeKind } from "../model.js";

/**
 * Deterministic reference patterns D2–D9, D13, D15–D18 from docs/conventions.md §6.
 * Everything here is line-based so that every hit carries a file line as evidence.
 * D1 (permission.task), D10 (command `agent:`), D11 (opencode.json), D12 (prompt include) live in graph.ts
 * because they read frontmatter/JSON rather than prose.
 */

export type SourceKind = "agent" | "agent-description" | "skill" | "command" | "instruction" | "plugin";

export type RefTargetKind = "agent" | "skill" | "command" | "script" | "npm" | "path" | "include";

export interface RawRef {
  rule: string;
  target: RefTargetKind;
  /** agent/skill/command name, npm script name, or the raw path as written */
  name: string;
  edge: EdgeKind;
  line: number;
  text: string;
  /** the token as written when it resolved through an alias (short agent name, skill directory name) */
  via?: string;
}

export interface Registry {
  /** canonical agent names (file basename) */
  agents: Set<string>;
  /** alias -> canonical name: "folder/agent-name" for agents in nested directories */
  agentAliases: Map<string, string>;
  /** skill frontmatter names */
  skills: Set<string>;
  /** skill directory name -> frontmatter name (they differ in rare cases) */
  skillDirs: Map<string, string>;
  commands: Set<string>;
  stopwords: Set<string>;
  /**
   * Patterns whose `@mention` match is not an agent reference — e.g. the Gherkin tag families a
   * BDD repo documents in prose (`@tc-001`), which are shaped exactly like an unknown agent name.
   * Configured through `agentMentionIgnorePatterns`; empty by default so the D2 rule is unchanged
   * until a project opts in. Optional so a caller that does not know about it keeps working.
   */
  agentMentionIgnore?: RegExp[];
}

export interface ExtractOptions {
  source: SourceKind;
  registry: Registry;
  /** 1-based line number of the first line of `text` in the original file */
  startLine: number;
}

const KEBAB = /^(?:[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9-]*$/;

// D2 — @mention. Lowercase kebab only (Java/TS annotations are CamelCase), not preceded by word chars (emails),
// not followed by word chars. An optional single "folder/" prefix covers agents kept in sub-directories
// (`@test-wizard/test-wizard-builder`); npm scopes (`@scope/pkg`) are filtered out by the registry lookup.
const AT_MENTION = /(^|[^\w@./-])@((?:[a-z][a-z0-9-]*\/)?[a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![\w/])/g;
// D4 — explicit SKILL.md path. Captures the directory name.
const SKILL_PATH = /\.opencode\/[A-Za-z0-9._-]+\/([A-Za-z0-9._-]+)\/SKILL\.md/g;
// D18 — `skill://<name>` URI (agent-eval prompt convention). Skill name or directory name; unknown names become externals.
const SKILL_URI = /\bskill:\/\/([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)/g;
// D6 — backticked token
const BACKTICK = /`([^`\n]+)`/g;
// D7 — script invocation
const SCRIPT_CALL =
  /(?:^|[\s;&|(`"'])(?:node|bun|deno\s+run|npx\s+tsx|tsx|bash|sh|zsh|python3?|pwsh|powershell(?:\s+-File)?)\s+((?:\.{1,2}\/)?[\w@.][\w./@-]*\.(?:[cm]?js|[cm]?ts|sh|py|ps1))(?![\w.])/g;
// D14 — relative imports inside scripts/plugins. Anchored to statement starts so that import lines embedded in
// code-generator string templates (`lines.push("import x from './y'")`) are not mistaken for real imports.
const RELATIVE_IMPORT =
  /^\s*(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|(?:const|let|var)\s+[^=]+=\s*(?:await\s+)?(?:require|import)\(\s*)["'](\.{1,2}\/[^"']+)["']/;
// D8 — npm scripts
const NPM_RUN = /\b(?:npm|pnpm|bun)\s+(?:run|run-script)\s+([\w:.-]+)|\bnpm\s+(test|start)\b(?!\s*[:=])/g;
// D9 — slash command
const SLASH_CMD = /(?:^|[\s(`|"'])\/([a-z][a-z0-9-]*)(?![\w/.-])/g;
// D13 — markdown link target
const MD_LINK = /\]\(([^)\s]+)\)/g;
// D15 (plugin sources) — quoted path literal
const QUOTED_PATH = /["'`]((?:\.opencode|artifacts)\/[^"'`\s]+)["'`]/g;

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const PATH_LIKE = /^(?!https?:)(?![#$])[^\s*<>{}|"'`]*\/[^\s*<>{}|"'`]*\.[A-Za-z0-9]{1,6}$/;

const isPathLike = (token: string): boolean => PATH_LIKE.test(token) && !token.endsWith("/SKILL.md");

function agentEdgeFor(source: SourceKind): EdgeKind {
  return source === "agent" || source === "command" ? "delegates-to" : "mentions";
}

/**
 * True when the project opted this mention out of the D2 agent rule via
 * `agentMentionIgnorePatterns` (see `AtlasConfig`). Case-insensitive, and a pattern without flags
 * is retried with `i` so `@UI-COVER` is covered by `/^ui-/`.
 */
function isIgnoredAgentMention(name: string, patterns: RegExp[] | undefined): boolean {
  if (!patterns?.length) return false;
  return patterns.some((re) => re.test(name) || (re.flags.includes("i") ? false : new RegExp(re.source, "i").test(name)));
}

function skillEdgeFor(source: SourceKind): EdgeKind {
  return source === "agent" || source === "command" ? "uses-skill" : "mentions";
}

export function extractReferences(text: string, opts: ExtractOptions): RawRef[] {
  const { source, registry, startLine } = opts;
  const refs: RawRef[] = [];
  const seen = new Set<string>();
  const add = (ref: RawRef) => {
    const key = `${ref.line}|${ref.target}|${ref.name}|${ref.edge}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };

  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, idx) => {
    const line = rawLine;
    const lineNo = startLine + idx;
    const trimmed = line.trim();
    const base = { line: lineNo, text: trimmed };

    // D2 @mentions
    for (const m of line.matchAll(AT_MENTION)) {
      const raw = m[2]!;
      const canonical = registry.agents.has(raw) ? raw : registry.agentAliases.get(raw);
      if (canonical) {
        add({ ...base, rule: "D2", target: "agent", name: canonical, edge: agentEdgeFor(source), ...(canonical !== raw ? { via: raw } : {}) });
      } else if (!raw.includes("/") && raw.includes("-") && !isIgnoredAgentMention(raw, registry.agentMentionIgnore)) {
        add({ ...base, rule: "D2", target: "agent", name: raw, edge: agentEdgeFor(source) });
      }
    }

    // D4 skill path
    for (const m of line.matchAll(SKILL_PATH)) {
      const dir = m[1]!;
      const name = registry.skillDirs.get(dir) ?? dir;
      add({ ...base, rule: "D4", target: "skill", name, edge: skillEdgeFor(source) });
    }

    // D18 skill:// URI
    for (const m of line.matchAll(SKILL_URI)) {
      const raw = m[1]!;
      const name = registry.skills.has(raw) ? raw : (registry.skillDirs.get(raw) ?? raw);
      add({ ...base, rule: "D18", target: "skill", name, edge: skillEdgeFor(source), ...(name !== raw ? { via: raw } : {}) });
    }

    // D5 rule-card heading
    const heading = HEADING.exec(line);
    if (heading && /rule card/i.test(heading[2]!)) {
      const tokens = heading[2]!.replace(/`/g, "").split(/[^a-z0-9-]+/i);
      for (const t of tokens) {
        const name = t.toLowerCase();
        if (registry.skills.has(name)) add({ ...base, rule: "D5", target: "skill", name, edge: skillEdgeFor(source) });
      }
    }

    // D6 backticked names (skills, agents, commands) + D15 backticked paths
    for (const m of line.matchAll(BACKTICK)) {
      const token = m[1]!.trim();
      if (KEBAB.test(token)) {
        const skillName = registry.skills.has(token) ? token : registry.skillDirs.get(token);
        if (skillName) {
          const stop = registry.stopwords.has(token);
          if (!stop || /\bskill\b/i.test(line)) {
            add({ ...base, rule: "D6", target: "skill", name: skillName, edge: skillEdgeFor(source) });
          }
        } else if (registry.agents.has(token) || registry.agentAliases.has(token)) {
          add({ ...base, rule: "D6", target: "agent", name: registry.agentAliases.get(token) ?? token, edge: "mentions" });
        } else if (registry.commands.has(token)) {
          add({ ...base, rule: "D6", target: "command", name: token, edge: "mentions" });
        }
      } else if (isPathLike(token)) {
        add({ ...base, rule: "D15", target: "path", name: token, edge: "mentions" });
      }
    }

    // D7 script invocation
    for (const m of line.matchAll(SCRIPT_CALL)) {
      add({ ...base, rule: "D7", target: "script", name: m[1]!, edge: "runs-script" });
    }

    // D8 npm run
    for (const m of line.matchAll(NPM_RUN)) {
      const name = m[1] ?? m[2];
      if (name) add({ ...base, rule: "D8", target: "npm", name, edge: "runs-script" });
    }

    // D9 slash command
    for (const m of line.matchAll(SLASH_CMD)) {
      const name = m[1]!;
      if (registry.commands.has(name)) add({ ...base, rule: "D9", target: "command", name, edge: "invokes-command" });
    }

    // D13 markdown links to local files
    for (const m of line.matchAll(MD_LINK)) {
      const target = m[1]!;
      if (isPathLike(target)) add({ ...base, rule: "D13", target: "path", name: target, edge: "mentions" });
    }

    // D15 quoted literals in plugin/script sources
    if (source === "plugin") {
      for (const m of line.matchAll(QUOTED_PATH)) {
        add({ ...base, rule: "D15", target: "path", name: m[1]!, edge: "mentions" });
      }
    }
  });

  return refs;
}

export interface PathRef {
  path: string;
  line: number;
  text: string;
}

export interface WriteSections {
  allowed: PathRef[];
  denied: PathRef[];
}

const ALLOWED_HEADING = /where you (may|can|are allowed to) write|allowed (to )?write|write scope/i;
const DENIED_HEADING = /(never|must not|may not|not allowed to|forbidden to) write/i;

/**
 * D16 — "Where you may write" / "Where you must NEVER write" sections (seen in 6 of 14 real agents).
 * Collects backticked path-ish tokens until the next heading of the same or higher level.
 */
export function extractWriteSections(text: string, startLine: number): WriteSections {
  const out: WriteSections = { allowed: [], denied: [] };
  const lines = text.split(/\r?\n/);
  let mode: "allowed" | "denied" | null = null;
  let level = 0;
  lines.forEach((line, idx) => {
    const h = HEADING.exec(line);
    if (h) {
      const lvl = h[1]!.length;
      const title = h[2]!;
      if (mode && lvl <= level) mode = null;
      if (DENIED_HEADING.test(title)) {
        mode = "denied";
        level = lvl;
      } else if (ALLOWED_HEADING.test(title)) {
        mode = "allowed";
        level = lvl;
      }
      return;
    }
    if (!mode) return;
    for (const m of line.matchAll(BACKTICK)) {
      const token = m[1]!.trim();
      if (/\s/.test(token)) continue;
      if (token.includes("/") || token.includes("*") || /\.[a-z0-9]+$/i.test(token)) {
        out[mode].push({ path: token, line: startLine + idx, text: line.trim() });
      }
    }
  });
  return out;
}

export interface CommandPlaceholders {
  shell: string[];
  includes: PathRef[];
  usesArguments: boolean;
}

/** D17 — command template placeholders: !`shell`, @file includes, $ARGUMENTS / $n. */
export function extractCommandPlaceholders(text: string, startLine: number): CommandPlaceholders {
  const shell: string[] = [];
  const includes: PathRef[] = [];
  let usesArguments = false;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const m of line.matchAll(/!`([^`]+)`/g)) shell.push(m[1]!.trim());
    for (const m of line.matchAll(/(?:^|\s)@((?:[\w.-]+\/)+[\w.-]+|[\w-]+\.[A-Za-z0-9]+)(?![\w/])/g)) {
      includes.push({ path: m[1]!, line: startLine + idx, text: line.trim() });
    }
    if (/\$ARGUMENTS\b|\$\d\b/.test(line)) usesArguments = true;
  });
  return { shell, includes, usesArguments };
}

/** D14 — relative `require()` / `import` targets in a script or plugin source. */
export function extractRelativeImports(source: string): PathRef[] {
  const out: PathRef[] = [];
  // Lines that start inside a multi-line template literal (code generators emitting `import … from "./x"`
  // as generated source) are not real imports. Track unescaped backticks per line; nested `${`…`}` is rare
  // enough to ignore.
  let inTemplate = false;
  source.split(/\r?\n/).forEach((line, idx) => {
    const startsInside = inTemplate;
    const ticks = line.replace(/\\./g, "").match(/`/g)?.length ?? 0;
    if (ticks % 2 === 1) inTemplate = !inTemplate;
    if (startsInside) return;
    const m = RELATIVE_IMPORT.exec(line);
    if (m) out.push({ path: m[1]!, line: idx + 1, text: line.trim() });
  });
  return out;
}

/** D12 — `prompt: "{file:./path}"` */
export function parsePromptInclude(prompt: unknown): string | undefined {
  if (typeof prompt !== "string") return undefined;
  const m = /^\{file:\s*([^}]+)\}$/.exec(prompt.trim());
  return m ? m[1]!.trim() : undefined;
}
