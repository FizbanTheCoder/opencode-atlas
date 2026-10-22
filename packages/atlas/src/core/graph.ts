import path from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import type { AtlasConfig } from "../config.js";
import { assignGroups } from "./groups.js";
import { applySeverityOverrides, lintGraph, sortIssues } from "./lint.js";
import {
  externalId,
  nodeId,
  type AtlasEdge,
  type AtlasGraph,
  type AtlasNode,
  type EdgeKind,
  type LintIssue,
  type NodeKind,
  type ProjectMeta,
  type UnresolvedPathRef,
} from "./model.js";
import { asBoolean, asString, parseMarkdown, type ParsedMarkdown } from "./parsers/frontmatter.js";
import { evaluateTaskPermission, explicitTaskRules, isGlobPattern } from "./parsers/permission.js";
import {
  extractCommandPlaceholders,
  extractReferences,
  extractRelativeImports,
  extractWriteSections,
  parsePromptInclude,
  type RawRef,
  type Registry,
  type SourceKind,
} from "./parsers/references.js";
import { scanProject, toPosix, type ScannedFile, type ScanResult } from "./scanner.js";

const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SCRIPT_EXT = /\.(?:[cm]?js|[cm]?ts|sh|py|ps1)$/i;

interface TextSource {
  kind: SourceKind;
  nodeId: string;
  /** absolute path of the file the text came from (for relative path resolution) */
  absPath?: string;
  relPath?: string;
  text: string;
  startLine: number;
}

interface AgentEntity {
  /**
   * Canonical name as OpenCode registers it: path inside agents/ without ".md", so a nested file
   * agents/test-wizard/test-wizard-builder.md is "test-wizard/test-wizard-builder"
   * (source: packages/opencode/src/config/agent.ts, glob "{agent,agents}/**\/*.md" + configEntryNameFromPath).
   */
  name: string;
  /** Short form (file basename) when the agent lives in a sub-directory — what prompts tend to write after "@". */
  short?: string;
  file?: ScannedFile;
  fm: Record<string, unknown>;
  body: string;
  bodyStartLine: number;
  parsed?: ParsedMarkdown;
  inline: boolean;
  promptFile?: string;
}

interface SkillEntity {
  name: string;
  dirName: string;
  file: ScannedFile;
  parsed: ParsedMarkdown;
  misplaced: boolean;
  companionFiles: string[];
}

interface CommandEntity {
  name: string;
  file?: ScannedFile;
  fm: Record<string, unknown>;
  body: string;
  bodyStartLine: number;
  parsed?: ParsedMarkdown;
  inline: boolean;
}

export interface BuildOptions {
  /** Fixed timestamp for deterministic snapshots. */
  now?: () => string;
}

class GraphBuilder {
  readonly nodes = new Map<string, AtlasNode>();
  readonly edges = new Map<string, AtlasEdge>();
  readonly issues: LintIssue[] = [];
  readonly parentHints = new Map<string, string>();
  readonly externalTools = new Set<string>();
  /** agent node id → its `permission.task` (frontmatter merged with the inline opencode.json entry); absent = none declared (D-2). */
  readonly agentTasks = new Map<string, unknown>();
  /** skill name → absolute path of its SKILL.md, so paths written relative to a skill (`reference/x.md`) can be resolved (D-3). */
  readonly skillFiles = new Map<string, string>();
  readonly statePatterns: RegExp[];

  constructor(
    readonly scan: ScanResult,
    readonly config: AtlasConfig,
  ) {
    this.statePatterns = config.statePathPatterns.map((p) => new RegExp(p));
  }

  get root(): string {
    return this.scan.root;
  }

  // ---------- node / edge helpers ----------

  node(kind: NodeKind, name: string, init: Partial<AtlasNode> = {}): AtlasNode {
    const id = kind === "external" ? name : nodeId(kind, name);
    const existing = this.nodes.get(id);
    if (existing) {
      if (init.meta) Object.assign(existing.meta, init.meta);
      if (init.path && !existing.path) existing.path = init.path;
      if (init.summary && !existing.summary) existing.summary = init.summary;
      return existing;
    }
    const n: AtlasNode = { id, kind, name: init.name ?? name, meta: init.meta ?? {} };
    if (init.path) n.path = init.path;
    if (init.summary) n.summary = init.summary;
    this.nodes.set(id, n);
    return n;
  }

  external(expectedKind: NodeKind, name: string): AtlasNode {
    return this.node("external", externalId(expectedKind, name), { name, meta: { expectedKind } });
  }

  edge(from: string, to: string, kind: EdgeKind, rule: string, evidence: string, meta?: Record<string, unknown>): void {
    if (from === to) return;
    const key = `${from}|${to}|${kind}`;
    const existing = this.edges.get(key);
    if (existing) {
      if (!existing.rules!.includes(rule)) existing.rules!.push(rule);
      if (meta) existing.meta = { ...(existing.meta ?? {}), ...meta };
      return;
    }
    this.edges.set(key, { from, to, kind, source: "static", confidence: 1, evidence, rule, rules: [rule], ...(meta ? { meta } : {}) });
  }

  /** A path inside `.opencode/skills/<dir>/…` also counts as a reference to that skill (its scripts and reference docs belong to it). */
  linkOwningSkill(from: string, rel: string, registry: Registry, evidence: string): void {
    const m = /^\.opencode\/skills?\/([^/]+)\//.exec(rel);
    if (!m) return;
    const skillName = registry.skillDirs.get(m[1]!);
    if (!skillName) return;
    const to = nodeId("skill", skillName);
    if (to === from) return;
    const fromNode = this.nodes.get(from);
    const kind: EdgeKind = fromNode?.kind === "agent" || fromNode?.kind === "command" ? "uses-skill" : "mentions";
    this.edge(from, to, kind, "D15", evidence);
  }

  issue(issue: LintIssue): void {
    this.issues.push(issue);
  }

  private readonly aggregated = new Map<string, { issue: LintIssue; count: number }>();

  /** Same finding repeated on many lines (e.g. the same short @mention 20 times) is reported once with a count. */
  issueOnce(key: string, issue: LintIssue): void {
    const prev = this.aggregated.get(key);
    if (prev) prev.count++;
    else this.aggregated.set(key, { issue, count: 1 });
  }

  flushAggregated(): void {
    for (const { issue, count } of this.aggregated.values()) {
      this.issues.push(count > 1 ? { ...issue, message: `${issue.message} (${count} occurrences, first at line ${issue.line ?? "?"})` } : issue);
    }
    this.aggregated.clear();
  }

  evidence(relPath: string | undefined, line: number, text: string): string {
    const loc = relPath ? `${relPath}:${line}` : `inline:${line}`;
    return `${loc}: ${text.length > 200 ? text.slice(0, 197) + "…" : text}`;
  }

  // ---------- path resolution ----------

  async resolvePath(raw: string, fromAbs?: string): Promise<{ rel: string; exists: boolean }> {
    const cleaned = raw.replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/+$/, "");
    const candidates: string[] = [path.join(this.root, cleaned)];
    if (fromAbs) candidates.push(path.resolve(path.dirname(fromAbs), cleaned));
    candidates.push(path.join(this.root, ".opencode", cleaned));
    for (const abs of candidates) {
      try {
        await stat(abs);
        const rel = toPosix(path.relative(this.root, abs));
        if (!rel.startsWith("..")) return { rel, exists: true };
      } catch {
        /* try next */
      }
    }
    // not found: best guess is root-relative as written (or relative to the referencing file if it walks up)
    const guess = cleaned.startsWith("../") && fromAbs ? toPosix(path.relative(this.root, path.resolve(path.dirname(fromAbs), cleaned))) : cleaned;
    return { rel: guess, exists: false };
  }

  isStatePath(rel: string): boolean {
    return this.statePatterns.some((re) => re.test(rel));
  }

  /** Creates (or reuses) the node for a referenced file path. Returns undefined when the reference should be ignored. */
  async fileNode(raw: string, fromAbs: string | undefined, opts: { declared: boolean }): Promise<AtlasNode | undefined> {
    const { rel, exists } = await this.resolvePath(raw, fromAbs);
    if (rel.startsWith("..")) return undefined;
    if (!exists && !rel.startsWith(".opencode/")) return undefined; // project files outside .opencode/: only when they exist
    if (rel.endsWith("/SKILL.md")) return undefined; // handled by D4
    let kind: NodeKind = "file";
    if (exists && SCRIPT_EXT.test(rel)) kind = "script";
    else if (this.isStatePath(rel)) kind = "state-file";
    // Scripts display their basename (id stays kind:relPath); files and state files keep the path as their name.
    const n = this.node(kind, rel, { path: rel, ...(kind === "script" ? { name: path.basename(rel) } : {}), meta: { exists } });
    if (kind === "script" && n.meta.role === undefined) n.meta.role = "script";
    if (!exists) n.meta.declared = opts.declared;
    return n;
  }

  // ---------- reference application ----------

  /**
   * Skills named on each line (D4 SKILL.md path, D5/D6 name, or any path inside `.opencode/skills/<dir>/`), as the
   * absolute path of their SKILL.md. A relative path on the same line (`reference/rationale.md`) is resolved against
   * that skill's directory before the usual candidates (D-3 exception).
   */
  skillsByLine(refs: RawRef[], registry: Registry): Map<number, string[]> {
    const out = new Map<number, string[]>();
    const add = (line: number, skillName: string | undefined) => {
      const abs = skillName ? this.skillFiles.get(skillName) : undefined;
      if (!abs) return;
      const list = out.get(line) ?? out.set(line, []).get(line)!;
      if (!list.includes(abs)) list.push(abs);
    };
    for (const ref of refs) {
      if (ref.target === "skill") add(ref.line, ref.name);
      else if (ref.target === "path" || ref.target === "script") {
        const m = /^\.opencode\/skills?\/([^/]+)\//.exec(ref.name.replace(/^\.\//, ""));
        if (m) add(ref.line, registry.skillDirs.get(m[1]!));
      }
    }
    return out;
  }

  async applyRefs(src: TextSource, refs: RawRef[], registry: Registry): Promise<void> {
    const from = src.nodeId;
    const skillsOnLine = this.skillsByLine(refs, registry);
    for (const ref of refs) {
      const ev = this.evidence(src.relPath, ref.line, ref.text);
      switch (ref.target) {
        case "agent": {
          // D-2: an @mention in the body of an agent that declares no permission.task is prose about another agent
          // (a caller as often as a callee), not a delegation — keep it as `mentions` with an unknown direction.
          let edgeKind = ref.edge;
          let edgeMeta: Record<string, unknown> | undefined;
          if (ref.rule === "D2" && ref.edge === "delegates-to" && src.kind === "agent" && !this.agentTasks.has(from)) {
            edgeKind = "mentions";
            edgeMeta = { direction: "unknown" };
          }
          if (registry.agents.has(ref.name)) {
            this.edge(from, nodeId("agent", ref.name), edgeKind, ref.rule, ev, edgeMeta);
            if (ref.via && ref.rule === "D2") {
              this.issueOnce(`short|${from}|${ref.name}`, {
                rule: "agent-mentioned-by-short-name",
                severity: "warning",
                message: `${from} writes "@${ref.via}" but OpenCode registers that agent as "${ref.name}" (it lives in a sub-directory) — a task call with the short name will not resolve`,
                nodeId: from,
                ...(src.relPath ? { path: src.relPath } : {}),
                line: ref.line,
              });
            }
          } else if (ref.rule === "D2") {
            const ext = this.external("agent", ref.name);
            this.edge(from, ext.id, edgeKind, ref.rule, ev, edgeMeta);
          }
          break;
        }
        case "skill": {
          if (registry.skills.has(ref.name)) {
            this.edge(from, nodeId("skill", ref.name), ref.edge, ref.rule, ev);
          } else {
            const ext = this.external("skill", ref.name);
            this.edge(from, ext.id, ref.edge, ref.rule, ev);
          }
          break;
        }
        case "command": {
          if (registry.commands.has(ref.name)) this.edge(from, nodeId("command", ref.name), ref.edge, ref.rule, ev);
          break;
        }
        case "script": {
          const { rel, exists } = await this.resolvePath(ref.name, src.absPath);
          if (exists) {
            const n = this.node("script", rel, { path: rel, name: path.basename(rel), meta: { exists: true } });
            if (n.meta.role === undefined) n.meta.role = "script";
            this.edge(from, n.id, "runs-script", ref.rule, ev);
            this.linkOwningSkill(from, rel, registry, ev);
          } else {
            this.issueOnce(`script-missing|${from}|${ref.name}`, {
              rule: "referenced-script-missing",
              severity: "warning",
              message: `${from} runs "${ref.name}" but the file was not found (looked in project root, next to the referencing file and under .opencode/)`,
              nodeId: from,
              ...(src.relPath ? { path: src.relPath } : {}),
              line: ref.line,
            });
          }
          break;
        }
        case "npm": {
          const scriptBody = this.scan.packageScripts[ref.name];
          if (scriptBody === undefined) {
            this.issue({
              rule: "npm-script-unknown",
              severity: "warning",
              message: `${from} runs "npm run ${ref.name}" but package.json${this.scan.packageJsonPath ? "" : " (missing)"} has no such script`,
              nodeId: from,
              ...(src.relPath ? { path: src.relPath } : {}),
              line: ref.line,
            });
            break;
          }
          const inner = extractReferences(scriptBody, { source: "instruction", registry, startLine: 1 }).filter((r) => r.target === "script");
          if (inner.length === 0) {
            this.recordExternalTool(from, `npm run ${ref.name} → ${scriptBody}`);
            break;
          }
          for (const r of inner) {
            const { rel, exists } = await this.resolvePath(r.name, undefined);
            if (!exists) {
              this.issue({ rule: "referenced-script-missing", severity: "warning", message: `package.json script "${ref.name}" runs "${r.name}" which does not exist`, nodeId: from, path: "package.json" });
              continue;
            }
            const n = this.node("script", rel, { path: rel, name: path.basename(rel), meta: { exists: true } });
            if (n.meta.role === undefined) n.meta.role = "script";
            const via = `${ev} (via package.json "${ref.name}")`;
            this.edge(from, n.id, "runs-script", "D8", via);
            this.linkOwningSkill(from, rel, registry, via);
          }
          break;
        }
        case "path": {
          let n: AtlasNode | undefined;
          // D-3 exception: `reference/x.md` next to `.opencode/skills/<x>/SKILL.md` on the same line belongs to that skill
          if (!/^(?:\.\/)?\.opencode\//.test(ref.name) && !path.isAbsolute(ref.name)) {
            for (const skillAbs of skillsOnLine.get(ref.line) ?? []) {
              const { exists } = await this.resolvePath(ref.name, skillAbs);
              if (!exists) continue;
              n = await this.fileNode(ref.name, skillAbs, { declared: true });
              if (n) break;
            }
          }
          n ??= await this.fileNode(ref.name, src.absPath, { declared: true });
          if (n) {
            this.edge(from, n.id, "mentions", ref.rule, ev);
            if (n.path) this.linkOwningSkill(from, n.path, registry, ev);
          } else {
            this.recordUnresolvedPath(from, ref.name, ref.line);
          }
          break;
        }
        case "include":
          break;
      }
    }
  }

  recordExternalTool(fromId: string, tool: string): void {
    this.externalTools.add(tool);
    const n = this.nodes.get(fromId);
    if (!n) return;
    const list = (n.meta.externalTools as string[] | undefined) ?? [];
    if (!list.includes(tool)) list.push(tool);
    n.meta.externalTools = list;
  }

  /** Keeps both the plain list (renderers) and the line-bearing list (lint `referenced-path-missing`, D-3). */
  recordUnresolvedPath(fromId: string, p: string, line: number): void {
    const n = this.nodes.get(fromId);
    if (!n) return;
    const list = (n.meta.unresolvedPaths as string[] | undefined) ?? [];
    if (!list.includes(p)) list.push(p);
    n.meta.unresolvedPaths = list;
    const refs = (n.meta.unresolvedPathRefs as UnresolvedPathRef[] | undefined) ?? [];
    if (!refs.some((r) => r.path === p)) refs.push({ path: p, line });
    n.meta.unresolvedPathRefs = refs;
  }

  nonStandardFields(fm: Record<string, unknown>, known: string[]): string[] {
    return Object.keys(fm).filter((k) => !known.includes(k)).sort();
  }
}

const IMPORT_SUFFIXES = ["", ".js", ".cjs", ".mjs", ".ts", ".mts", ".cts", "/index.js", "/index.cjs", "/index.mjs", "/index.ts"];

async function resolveImport(fromDir: string, spec: string): Promise<string | undefined> {
  for (const suffix of IMPORT_SUFFIXES) {
    const candidate = path.resolve(fromDir, spec + suffix);
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      /* next */
    }
  }
  return undefined;
}

async function readText(abs: string): Promise<string> {
  return (await readFile(abs, "utf8")).replace(/^﻿/, "");
}

async function listCompanionFiles(skillDir: string, root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules") continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.name !== "SKILL.md") out.push(toPosix(path.relative(root, abs)));
    }
  }
  await walk(skillDir);
  return out.sort();
}

/**
 * Builds the static graph for one project directory. Deterministic: nodes and edges are sorted, timestamps injectable.
 */
/** Message of a frontmatter parse error: where it is, and that nothing else of the frontmatter was read because of it. */
function frontmatterErrorMessage(rel: string, parsed: ParsedMarkdown): string {
  const hint = /duplicated mapping key/i.test(parsed.error ?? "") ? " Remove the repeated key." : "";
  return `${rel}${parsed.errorLine ? `:${parsed.errorLine}` : ""}: ${parsed.error}.${hint} The rest of the frontmatter (description, mode, permission …) is not read until this is fixed, so other findings about this file may be consequences of it.`;
}

export async function buildGraph(rootInput: string, config: AtlasConfig, options: BuildOptions = {}): Promise<AtlasGraph> {
  const scan = await scanProject(rootInput, config);
  const b = new GraphBuilder(scan, config);
  const cfg = scan.config?.data ?? {};

  if (scan.config?.error) {
    b.issue({ rule: "config-parse-error", severity: "error", message: `cannot parse ${scan.config.relPath}: ${scan.config.error}`, path: scan.config.relPath });
  }

  // ---------- parse agents ----------
  const agents = new Map<string, AgentEntity>();
  for (const f of scan.files.filter((f) => f.role === "agent")) {
    const parsed = parseMarkdown(await readText(f.absPath));
    // ".opencode/agents/<sub>/<name>.md" → OpenCode name "<sub>/<name>"
    const name = f.relPath.split("/").slice(2).join("/").replace(/\.md$/, "");
    const short = name.includes("/") ? path.posix.basename(name) : undefined;
    if (agents.has(name)) {
      b.issue({ rule: "duplicate-name", severity: "error", message: `agent "${name}" defined in both ${agents.get(name)!.file?.relPath} and ${f.relPath}`, nodeId: nodeId("agent", name), path: f.relPath });
      continue;
    }
    const entity: AgentEntity = { name, file: f, fm: parsed.data, body: parsed.content, bodyStartLine: parsed.bodyStartLine, parsed, inline: false, ...(short ? { short } : {}) };
    if (parsed.error) b.issue({ rule: "frontmatter-parse-error", severity: "error", message: frontmatterErrorMessage(f.relPath, parsed), nodeId: nodeId("agent", name), path: f.relPath, line: parsed.errorLine ?? 1 });
    agents.set(name, entity);
  }
  // inline agents from opencode.json `agent`
  const inlineAgents = cfg.agent;
  if (inlineAgents && typeof inlineAgents === "object") {
    for (const [name, def] of Object.entries(inlineAgents as Record<string, unknown>)) {
      const fm = (def && typeof def === "object" ? def : {}) as Record<string, unknown>;
      const existing = agents.get(name);
      if (existing) {
        existing.fm = { ...existing.fm, ...fm };
        existing.inline = true; // merged
        continue;
      }
      const prompt = asString(fm.prompt);
      agents.set(name, { name, fm, body: prompt && !parsePromptInclude(prompt) ? prompt : "", bodyStartLine: 1, inline: true });
    }
  }
  // D12 prompt includes
  for (const a of agents.values()) {
    const inc = parsePromptInclude(a.fm.prompt);
    if (!inc) continue;
    const fromAbs = a.file?.absPath ?? (scan.config ? path.join(scan.root, scan.config.relPath) : undefined);
    const { rel, exists } = await b.resolvePath(inc, fromAbs);
    a.promptFile = rel;
    if (exists) {
      const promptText = await readText(path.join(scan.root, ...rel.split("/")));
      a.body = `${promptText}\n${a.body}`;
    } else {
      b.issue({ rule: "prompt-file-missing", severity: "error", message: `agent "${a.name}" prompt include "${inc}" not found`, nodeId: nodeId("agent", a.name), ...(a.file ? { path: a.file.relPath } : {}) });
    }
  }

  // ---------- parse skills ----------
  const skills = new Map<string, SkillEntity>();
  for (const f of scan.files.filter((f) => f.role === "skill" || f.role === "skill-misplaced")) {
    const parsed = parseMarkdown(await readText(f.absPath));
    const dirName = path.basename(path.dirname(f.relPath));
    const fmName = asString(parsed.data.name);
    const name = fmName ?? dirName;
    const id = nodeId("skill", name);
    if (skills.has(name)) {
      b.issue({ rule: "duplicate-name", severity: "error", message: `skill "${name}" defined in both ${skills.get(name)!.file.relPath} and ${f.relPath}`, nodeId: id, path: f.relPath });
      continue;
    }
    const companionFiles = await listCompanionFiles(path.dirname(f.absPath), scan.root);
    skills.set(name, { name, dirName, file: f, parsed, misplaced: f.role === "skill-misplaced", companionFiles });
    b.skillFiles.set(name, f.absPath);
  }

  // ---------- parse commands ----------
  const commands = new Map<string, CommandEntity>();
  for (const f of scan.files.filter((f) => f.role === "command")) {
    const parsed = parseMarkdown(await readText(f.absPath));
    const name = path.basename(f.relPath, ".md");
    if (commands.has(name)) {
      b.issue({ rule: "duplicate-name", severity: "error", message: `command "${name}" defined in both ${commands.get(name)!.file?.relPath} and ${f.relPath}`, nodeId: nodeId("command", name), path: f.relPath });
      continue;
    }
    if (parsed.error) b.issue({ rule: "frontmatter-parse-error", severity: "error", message: frontmatterErrorMessage(f.relPath, parsed), nodeId: nodeId("command", name), path: f.relPath, line: parsed.errorLine ?? 1 });
    commands.set(name, { name, file: f, fm: parsed.data, body: parsed.content, bodyStartLine: parsed.bodyStartLine, parsed, inline: false });
  }
  const inlineCommands = cfg.command;
  if (inlineCommands && typeof inlineCommands === "object") {
    for (const [name, def] of Object.entries(inlineCommands as Record<string, unknown>)) {
      const fm = (def && typeof def === "object" ? def : {}) as Record<string, unknown>;
      const existing = commands.get(name);
      if (existing) {
        existing.fm = { ...existing.fm, ...fm };
        continue;
      }
      commands.set(name, { name, fm, body: asString(fm.template) ?? "", bodyStartLine: 1, inline: true });
    }
  }

  // ---------- registry ----------
  // short-name aliases (only when unambiguous and not itself a registered agent name)
  const shortCounts = new Map<string, number>();
  for (const a of agents.values()) if (a.short) shortCounts.set(a.short, (shortCounts.get(a.short) ?? 0) + 1);
  const agentAliases = new Map<string, string>();
  for (const a of agents.values()) {
    if (a.short && shortCounts.get(a.short) === 1 && !agents.has(a.short)) agentAliases.set(a.short, a.name);
  }
  const registry: Registry = {
    agents: new Set(agents.keys()),
    agentAliases,
    skills: new Set(skills.keys()),
    skillDirs: new Map([...skills.values()].map((s) => [s.dirName, s.name])),
    commands: new Set(commands.keys()),
    stopwords: new Set(config.skillNameStopwords),
    agentMentionIgnore: config.agentMentionIgnorePatterns.map((src) => new RegExp(src, "i")),
  };

  // ---------- nodes: agents ----------
  for (const a of agents.values()) {
    const id = nodeId("agent", a.name);
    const description = asString(a.fm.description);
    const task = (a.fm.permission as Record<string, unknown> | undefined)?.task;
    const meta: Record<string, unknown> = {
      mode: asString(a.fm.mode),
      hidden: asBoolean(a.fm.hidden),
      model: asString(a.fm.model),
      temperature: typeof a.fm.temperature === "number" ? a.fm.temperature : undefined,
      permission: a.fm.permission,
      tools: a.fm.tools,
      inline: a.inline,
      shortName: a.short,
      promptFile: a.promptFile,
      nonStandardFields: b.nonStandardFields(a.fm, config.knownFields.agent),
    };
    for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
    const n = b.node("agent", a.name, { meta, ...(a.file ? { path: a.file.relPath } : {}), ...(description ? { summary: description } : {}) });

    if (!description && !a.parsed?.error) { // with a YAML error the description is unreadable, not missing: frontmatter-parse-error is the finding
      b.issue({ rule: "agent-missing-description", severity: "error", message: `agent "${a.name}" has no description — OpenCode uses it to decide when to invoke the agent`, nodeId: id, ...(a.file ? { path: a.file.relPath, line: 1 } : {}) });
    }
    if (a.parsed && !a.parsed.hasFrontmatter) {
      b.issue({ rule: "agent-missing-frontmatter", severity: "error", message: `agent file ${a.file?.relPath} has no frontmatter`, nodeId: id, ...(a.file ? { path: a.file.relPath, line: 1 } : {}) });
    }

    // D1 permission.task
    if (task !== undefined) {
      b.agentTasks.set(id, task);
      const allowList: string[] = [];
      const denyList: string[] = [];
      for (const rule of explicitTaskRules(task)) {
        const canonical = registry.agents.has(rule.pattern) ? rule.pattern : registry.agentAliases.get(rule.pattern);
        if (!isGlobPattern(rule.pattern) && !canonical) {
          const ext = b.external("agent", rule.pattern);
          if (rule.value !== "deny") b.edge(id, ext.id, "delegates-to", "D1", `${a.file?.relPath ?? "inline"}: permission.task."${rule.pattern}": ${rule.value}`);
          continue;
        }
        const targets = isGlobPattern(rule.pattern)
          ? [...agents.values()].filter((t) => evaluateTaskPermission({ [rule.pattern]: rule.value }, t.name) !== undefined || (t.short && agentAliases.has(t.short) && evaluateTaskPermission({ [rule.pattern]: rule.value }, t.short) !== undefined)).map((t) => t.name)
          : [canonical!];
        for (const t of targets) {
          const effective = taskVerdict(task, agents.get(t)!);
          if (effective === "deny") {
            denyList.push(t);
            continue;
          }
          if (effective === undefined) continue;
          allowList.push(t);
          b.edge(id, nodeId("agent", t), "delegates-to", "D1", `${a.file?.relPath ?? "inline"}: permission.task."${rule.pattern}": ${rule.value}`);
        }
      }
      n.meta.taskAllowList = [...new Set(allowList)].sort();
      if (denyList.length) n.meta.taskDenyList = [...new Set(denyList)].sort();
      if (typeof task === "string") n.meta.taskDefault = task;
    }

    // D3 parent hint from description
    if (description) {
      const m = /\bfor\s+@([a-z][a-z0-9-]*)/.exec(description);
      if (m && registry.agents.has(m[1]!)) b.parentHints.set(id, nodeId("agent", m[1]!));
    }
  }

  // ---------- nodes: skills ----------
  for (const s of skills.values()) {
    const id = nodeId("skill", s.name);
    const fm = s.parsed.data;
    const description = asString(fm.description);
    const meta: Record<string, unknown> = {
      dirName: s.dirName,
      hasFrontmatter: s.parsed.hasFrontmatter,
      nameMatchesDir: s.name === s.dirName,
      companionFiles: s.companionFiles,
      nonStandardFields: b.nonStandardFields(fm, config.knownFields.skill),
      license: asString(fm.license),
      compatibility: asString(fm.compatibility),
      metadata: fm.metadata,
    };
    for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
    b.node("skill", s.name, { meta, path: s.file.relPath, ...(description ? { summary: description } : {}) });

    if (!s.parsed.hasFrontmatter) {
      b.issue({ rule: "skill-missing-frontmatter", severity: "error", message: `${s.file.relPath} has no frontmatter (name + description are required by OpenCode)`, nodeId: id, path: s.file.relPath, line: 1 });
    } else {
      if (s.parsed.error) b.issue({ rule: "frontmatter-parse-error", severity: "error", message: frontmatterErrorMessage(s.file.relPath, s.parsed), nodeId: id, path: s.file.relPath, line: s.parsed.errorLine ?? 1 });
      // a missing name / description is only a consequence while the frontmatter cannot be parsed: the parse error is the finding
      if (!s.parsed.error && !asString(fm.name)) b.issue({ rule: "skill-missing-name", severity: "error", message: `${s.file.relPath}: frontmatter has no name`, nodeId: id, path: s.file.relPath, line: 1 });
      if (!s.parsed.error && !description) b.issue({ rule: "skill-missing-description", severity: "error", message: `${s.file.relPath}: frontmatter has no description`, nodeId: id, path: s.file.relPath, line: 1 });
    }
    if (!SKILL_NAME_RE.test(s.name)) {
      b.issue({ rule: "skill-invalid-name", severity: "error", message: `skill name "${s.name}" violates ^[a-z0-9]+(-[a-z0-9]+)*$`, nodeId: id, path: s.file.relPath, line: 1 });
    }
    if (s.parsed.hasFrontmatter && asString(fm.name) && s.name !== s.dirName) {
      b.issue({ rule: "skill-name-mismatch", severity: "warning", message: `skill name "${s.name}" differs from its directory "${s.dirName}"`, nodeId: id, path: s.file.relPath, line: 1 });
    }
    if (s.misplaced) {
      b.issue({ rule: "skill-outside-skills-dir", severity: "error", message: `${s.file.relPath} is a SKILL.md outside .opencode/skills/<name>/ — OpenCode will not load it`, nodeId: id, path: s.file.relPath });
    }
  }

  // ---------- nodes: commands ----------
  for (const c of commands.values()) {
    const id = nodeId("command", c.name);
    const description = asString(c.fm.description);
    const placeholders = extractCommandPlaceholders(c.body, c.bodyStartLine);
    const meta: Record<string, unknown> = {
      agent: asString(c.fm.agent),
      model: asString(c.fm.model),
      subtask: asBoolean(c.fm.subtask),
      inline: c.inline,
      usesArguments: placeholders.usesArguments,
      shell: placeholders.shell.length ? placeholders.shell : undefined,
      nonStandardFields: b.nonStandardFields(c.fm, config.knownFields.command),
    };
    for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
    b.node("command", c.name, { meta, ...(c.file ? { path: c.file.relPath } : {}), ...(description ? { summary: description } : {}) });
    if (!description && !c.parsed?.error) b.issue({ rule: "command-missing-description", severity: "warning", message: `command "${c.name}" has no description`, nodeId: id, ...(c.file ? { path: c.file.relPath, line: 1 } : {}) });

    // D10 agent:
    const agent = asString(c.fm.agent);
    if (agent) {
      const target = registry.agents.has(agent) ? nodeId("agent", agent) : b.external("agent", agent).id;
      b.edge(id, target, "delegates-to", "D10", `${c.file?.relPath ?? "inline"}: agent: ${agent}`);
    }
    // D17 file includes
    for (const inc of placeholders.includes) {
      const n = await b.fileNode(inc.path, c.file?.absPath, { declared: true });
      if (n) b.edge(id, n.id, "reads", "D17", b.evidence(c.file?.relPath, inc.line, inc.text));
    }
  }

  // ---------- nodes: plugins, tools, scripts, mcp, instructions ----------
  const declaredPlugins = Array.isArray(cfg.plugin) ? (cfg.plugin as unknown[]).filter((p): p is string => typeof p === "string") : [];
  const declaredLocal = new Map<string, string>();
  const externalPlugins: string[] = [];
  for (const p of declaredPlugins) {
    const looksLocal = /^(\.{1,2}\/|\/|[A-Za-z]:\\|plugins?\/)/.test(p) || /\.(?:[cm]?js|[cm]?ts)$/.test(p);
    if (!looksLocal) {
      externalPlugins.push(p);
      continue;
    }
    const { rel, exists } = await b.resolvePath(p, undefined);
    declaredLocal.set(rel, p);
    if (!exists) b.issue({ rule: "plugin-missing", severity: "error", message: `opencode.json declares plugin "${p}" but the file does not exist`, path: scan.config?.relPath ?? "opencode.json" });
  }
  const pluginFiles = scan.files.filter((f) => f.role === "plugin");
  const pluginRels = new Set(pluginFiles.map((f) => f.relPath));
  for (const rel of declaredLocal.keys()) {
    if (!pluginRels.has(rel)) {
      const abs = path.join(scan.root, ...rel.split("/"));
      if (await stat(abs).then(() => true).catch(() => false)) pluginFiles.push({ role: "plugin", relPath: rel, absPath: abs });
    }
  }
  for (const f of pluginFiles) {
    b.node("plugin", f.relPath, { path: f.relPath, name: path.basename(f.relPath), meta: { declaredInConfig: declaredLocal.has(f.relPath), autoLoaded: pluginRels.has(f.relPath) } });
  }
  for (const f of scan.files.filter((f) => f.role === "tool")) {
    b.node("script", f.relPath, { path: f.relPath, name: path.basename(f.relPath), meta: { role: "tool", exists: true } });
  }
  for (const f of scan.files.filter((f) => f.role === "script")) {
    b.node("script", f.relPath, { path: f.relPath, name: path.basename(f.relPath), meta: { role: "script", exists: true } });
  }
  const mcp = cfg.mcp;
  if (mcp && typeof mcp === "object") {
    for (const [name, def] of Object.entries(mcp as Record<string, unknown>)) {
      const d = (def && typeof def === "object" ? def : {}) as Record<string, unknown>;
      const meta: Record<string, unknown> = { type: d.type, url: d.url, command: d.command, enabled: d.enabled };
      for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
      b.node("mcp-server", name, { meta });
    }
  }
  const instructionFiles = scan.files.filter((f) => f.role === "instruction");
  for (const f of instructionFiles) {
    b.node("instruction-file", f.relPath, { path: f.relPath, name: path.basename(f.relPath), meta: {} });
  }

  // ---------- text sources → references ----------
  const sources: TextSource[] = [];
  for (const a of agents.values()) {
    const id = nodeId("agent", a.name);
    const description = asString(a.fm.description);
    if (description) sources.push({ kind: "agent-description", nodeId: id, text: description, startLine: 1, ...(a.file ? { absPath: a.file.absPath, relPath: a.file.relPath } : {}) });
    sources.push({ kind: "agent", nodeId: id, text: a.body, startLine: a.bodyStartLine, ...(a.file ? { absPath: a.file.absPath, relPath: a.file.relPath } : {}) });
  }
  for (const s of skills.values()) {
    sources.push({ kind: "skill", nodeId: nodeId("skill", s.name), text: s.parsed.content, startLine: s.parsed.bodyStartLine, absPath: s.file.absPath, relPath: s.file.relPath });
  }
  for (const c of commands.values()) {
    sources.push({ kind: "command", nodeId: nodeId("command", c.name), text: c.body, startLine: c.bodyStartLine, ...(c.file ? { absPath: c.file.absPath, relPath: c.file.relPath } : {}) });
  }
  for (const f of instructionFiles) {
    sources.push({ kind: "instruction", nodeId: nodeId("instruction-file", f.relPath), text: await readText(f.absPath), startLine: 1, absPath: f.absPath, relPath: f.relPath });
  }
  for (const f of pluginFiles) {
    sources.push({ kind: "plugin", nodeId: nodeId("plugin", f.relPath), text: await readText(f.absPath), startLine: 1, absPath: f.absPath, relPath: f.relPath });
  }

  for (const src of sources) {
    const refs = extractReferences(src.text, { source: src.kind, registry, startLine: src.startLine });
    await b.applyRefs(src, refs, registry);

    // D16 write sections (agents and skills)
    if (src.kind === "agent" || src.kind === "skill") {
      const sections = extractWriteSections(src.text, src.startLine);
      const node = b.nodes.get(src.nodeId)!;
      if (sections.allowed.length) node.meta.allowedWrites = [...new Set(sections.allowed.map((p) => p.path))];
      if (sections.denied.length) node.meta.deniedWrites = [...new Set(sections.denied.map((p) => p.path))];
      for (const p of sections.allowed) {
        if (/[*?{}<>]/.test(p.path)) continue; // patterns stay in meta only
        const n = await b.fileNode(p.path, src.absPath, { declared: false });
        if (n) b.edge(src.nodeId, n.id, "writes", "D16", b.evidence(src.relPath, p.line, p.text));
      }
    }
  }

  // ---------- D14: relative imports between scripts / plugins ----------
  const codeNodes = [...b.nodes.values()].filter((n) => (n.kind === "script" || n.kind === "plugin") && n.path && /\.(?:[cm]?js|[cm]?ts)$/.test(n.path));
  for (const n of codeNodes) {
    const abs = path.join(scan.root, ...n.path!.split("/"));
    let source: string;
    try {
      source = await readText(abs);
    } catch {
      continue;
    }
    for (const imp of extractRelativeImports(source)) {
      const target = await resolveImport(path.dirname(abs), imp.path);
      if (!target) {
        b.issue({ rule: "script-import-missing", severity: "warning", message: `${n.path} imports "${imp.path}" which does not exist`, nodeId: n.id, path: n.path!, line: imp.line });
        continue;
      }
      const rel = toPosix(path.relative(scan.root, target));
      const t = b.node("script", rel, { path: rel, name: path.basename(rel), meta: { exists: true } });
      if (t.meta.role === undefined) t.meta.role = "script";
      b.edge(n.id, t.id, "runs-script", "D14", b.evidence(n.path, imp.line, imp.text));
    }
  }

  // ---------- delegation vs permission (decision 4) ----------
  for (const e of [...b.edges.values()]) {
    if (e.kind !== "delegates-to" || e.rule === "D1" || e.rule === "D10") continue;
    const fromNode = b.nodes.get(e.from);
    const toNode = b.nodes.get(e.to);
    if (!fromNode || fromNode.kind !== "agent" || !toNode || toNode.kind !== "agent") continue;
    const agent = agents.get(fromNode.name)!;
    const task = (agent.fm.permission as Record<string, unknown> | undefined)?.task;
    if (task === undefined) continue;
    const verdict = taskVerdict(task, agents.get(toNode.name)!);
    const line = e.evidence ? lineOf(e.evidence) : undefined;
    const loc = { ...(fromNode.path ? { path: fromNode.path } : {}), ...(line !== undefined ? { line } : {}) };
    if (verdict === "deny") {
      b.issue({ rule: "delegation-not-permitted", severity: "error", message: `agent "${fromNode.name}" delegates to @${toNode.name} but its permission.task denies it`, nodeId: fromNode.id, ...loc });
    } else if (verdict === undefined && typeof task === "object") {
      b.issue({ rule: "delegation-permission-unspecified", severity: "warning", message: `agent "${fromNode.name}" delegates to @${toNode.name} but no permission.task rule matches it`, nodeId: fromNode.id, ...loc });
    }
  }

  // ---------- finish ----------
  b.flushAggregated();
  const nodes = [...b.nodes.values()].sort((x, y) => x.id.localeCompare(y.id));
  const edges = [...b.edges.values()].sort((x, y) => x.from.localeCompare(y.from) || x.to.localeCompare(y.to) || x.kind.localeCompare(y.kind));
  assignGroups(nodes, edges, { configGroups: config.groups, minGroupSize: config.minGroupSize, parentHints: b.parentHints });
  const issues = sortIssues(applySeverityOverrides([...b.issues, ...lintGraph(nodes, edges)], config.lint.severity));

  const meta: ProjectMeta = {
    externalPlugins: externalPlugins.sort(),
    externalTools: [...b.externalTools].sort(),
    instructions: instructionFiles.map((f) => f.relPath),
  };
  if (scan.config) meta.configPath = scan.config.relPath;
  if (typeof cfg.default_agent === "string") meta.defaultAgent = cfg.default_agent;
  if (typeof cfg.subagent_depth === "number") meta.subagentDepth = cfg.subagent_depth;

  return {
    version: 1,
    projectRoot: toPosix(scan.root),
    generatedAt: (options.now ?? (() => new Date().toISOString()))(),
    nodes,
    edges,
    issues,
    meta,
  };
}

/**
 * permission.task verdict for a target agent that may be addressed by its short name or its "folder/name" form.
 * allow/ask on either form wins over deny (the explicit allow-list entry is the author's intent); deny on both = deny.
 */
function taskVerdict(task: unknown, target: AgentEntity): "allow" | "ask" | "deny" | undefined {
  const verdicts = [evaluateTaskPermission(task, target.name), target.short ? evaluateTaskPermission(task, target.short) : undefined];
  if (verdicts.includes("allow")) return "allow";
  if (verdicts.includes("ask")) return "ask";
  if (verdicts.includes("deny")) return "deny";
  return undefined;
}

function lineOf(evidence: string): number | undefined {
  const m = /^[^:]*(?::[A-Za-z]:)?[^:]*:(\d+):/.exec(evidence) ?? /:(\d+):/.exec(evidence);
  return m ? Number(m[1]) : undefined;
}
