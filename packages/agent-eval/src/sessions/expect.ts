import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ToolCall } from './model.js';
import type { GraphStructure } from './link.js';

/**
 * Expected behaviour (S25d): what a session *should* contain, so a missing step is a finding and not just an absence.
 * Two sources, merged:
 *  - the agent's own instructions (a line such as "always load the skill `guard` before …" is an obligation — but only for
 *    skills / delegations the agent already declares, which keeps the mining honest), and
 *  - an explicit config (`sessionExpect` in agent-eval.projects.json / `--expect <file>`): stage order, required skills,
 *    delegations and tools per agent, forbidden tools.
 * Corpus-learned expectations ("similar sessions do this step, this one skipped it") live in compare.ts.
 */

export interface AgentExpect {
  requireSkills?: string[];
  requireDelegations?: string[];
  requireTools?: string[];
  forbidTools?: string[];
}

export interface ExpectConfig {
  /** Order the workflow stages should first appear in (names as in `phase: X` markers). */
  stages?: string[];
  /** Per agent (name as in the project). */
  agents?: Record<string, AgentExpect>;
  /** Mine obligations from agent instructions (default true). */
  mineInstructions?: boolean;
  /** After the last write the work must be validated: by a subagent (name), a tool (name) or a shell command (substring). */
  validateAfterWrite?: { writers?: string[]; validators: string[] };
}

const MAX_LIST = 50;
const MAX_NAME = 120;

/** Keeps what is valid, reports the rest — a typo in the config must be visible, never silently change behaviour. */
export function sanitizeExpect(raw: unknown): { expect: ExpectConfig; ignored: string[] } {
  const expect: ExpectConfig = {};
  const ignored: string[] = [];
  if (raw === undefined || raw === null) return { expect, ignored };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { expect, ignored: ['(sessionExpect must be an object)'] };
  const list = (v: unknown, where: string): string[] | undefined => {
    if (!Array.isArray(v)) { ignored.push(`${where} (must be a list of names)`); return undefined; }
    const out = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= MAX_NAME).map((x) => x.trim()).slice(0, MAX_LIST);
    if (out.length !== v.length) ignored.push(`${where} (some entries are not short non-empty strings)`);
    return out;
  };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === 'stages') {
      const l = list(v, 'stages');
      if (l) expect.stages = l;
    } else if (k === 'validateAfterWrite') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { ignored.push('validateAfterWrite (must be an object with validators)'); continue; }
      const out: { writers?: string[]; validators: string[] } = { validators: [] };
      for (const [vk, vv] of Object.entries(v as Record<string, unknown>)) {
        const l = list(vv, `validateAfterWrite.${vk}`);
        if (vk === 'validators' && l) out.validators = l;
        else if (vk === 'writers' && l) out.writers = l;
        else if (vk !== 'validators' && vk !== 'writers') ignored.push(`validateAfterWrite.${vk} (unknown setting)`);
      }
      if (out.validators.length === 0) ignored.push('validateAfterWrite.validators (needs at least one validator)');
      else expect.validateAfterWrite = out;
    } else if (k === 'mineInstructions') {
      if (typeof v === 'boolean') expect.mineInstructions = v;
      else ignored.push('mineInstructions (must be true or false)');
    } else if (k === 'agents') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { ignored.push('agents (must be an object of agent → rules)'); continue; }
      const agents: Record<string, AgentExpect> = {};
      for (const [name, rules] of Object.entries(v as Record<string, unknown>).slice(0, 200)) {
        if (!rules || typeof rules !== 'object' || Array.isArray(rules)) { ignored.push(`agents.${name} (must be an object)`); continue; }
        const a: AgentExpect = {};
        for (const [rk, rv] of Object.entries(rules as Record<string, unknown>)) {
          if (rk === 'requireSkills' || rk === 'requireDelegations' || rk === 'requireTools' || rk === 'forbidTools') {
            const l = list(rv, `agents.${name}.${rk}`);
            if (l) a[rk] = l;
          } else ignored.push(`agents.${name}.${rk} (unknown setting)`);
        }
        agents[name] = a;
      }
      expect.agents = agents;
    } else ignored.push(`${k} (unknown setting)`);
  }
  return { expect, ignored };
}

// ---------- mining ----------

export interface Obligation {
  /** Agent node id (`agent:team/analyzer`) or, for config entries not in the graph, the lower-cased name. */
  agent: string;
  kind: 'skill' | 'delegation';
  /** Display name of the skill / agent. */
  target: string;
  evidence: string;
}

const MODAL = /\b(?:always|must|required?|mandatory|never skip|without fail|first (?:load|use|call)|zawsze|musisz|musi|wymagan\w+|obowiązkow\w+|koniecznie)\b/i;
// the obligation is a modal followed (shortly) by a verb of loading / calling, followed (shortly) by the name:
// "Always load the skill `x`", "you must delegate to y" — but not "every call MUST include `mode`" (a rule about arguments)
const SKILL_VERB = /\b(?:load|loads|use|invoke|apply|read|załaduj|użyj|skorzystaj|wczytaj)\b/i;
const DELEGATE_VERB = /\b(?:delegate|delegating|call|invoke|run|dispatch|hand off|deleguj|wywołaj|uruchom|przekaż)\b/i;
const CONDITIONAL = /^\s*(?:[-*>#\d.)]+\s*)?(?:if|when|in case|unless|jeśli|jeżeli|gdy|kiedy)\b/i;
const NEGATIVE = /\b(?:do not|don't|never (?:use|load|call|invoke|delegate)|nie używaj|nie ładuj|nie wywołuj|nie deleguj)\b/i;

const short = (name: string): string => name.split('/').pop()!;
const escapeRe = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The full name or the short name (after the last `/`), as a whole token — never a fragment of a longer word or path. */
const tokenRe = (name: string): RegExp => new RegExp(`(?<![\\w/-])(?:${escapeRe(name)}|${escapeRe(short(name))})(?![\\w-])`, 'i');

/** Obligations stated in an agent's instruction text, limited to the skills / delegations the agent declares. */
export function mineObligations(text: string, declared: { skills: string[]; delegations: string[] }): Array<{ kind: 'skill' | 'delegation'; target: string; evidence: string }> {
  const out: Array<{ kind: 'skill' | 'delegation'; target: string; evidence: string }> = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && l.length <= 600);
  const requires = (line: string, verb: RegExp, name: string): boolean => {
    const m = MODAL.exec(line);
    if (!m) return false;
    const rest = line.slice(m.index);
    const v = verb.exec(rest.slice(0, 120));
    if (!v) return false;
    const afterVerb = rest.slice(v.index + v[0].length, v.index + v[0].length + 140);
    return tokenRe(name).test(afterVerb);
  };
  for (const line of lines) {
    if (CONDITIONAL.test(line) || NEGATIVE.test(line)) continue;
    for (const name of declared.skills) if (requires(line, SKILL_VERB, name) && !out.some((o) => o.kind === 'skill' && o.target === name)) out.push({ kind: 'skill', target: name, evidence: line.slice(0, 240) });
    for (const name of declared.delegations) if (requires(line, DELEGATE_VERB, name) && !out.some((o) => o.kind === 'delegation' && o.target === name)) out.push({ kind: 'delegation', target: name, evidence: line.slice(0, 240) });
  }
  return out;
}

const MAX_AGENT_FILE_BYTES = 256 * 1024;

const stripFrontmatter = (text: string): string => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

/** Reads the instruction file of every agent of the graph (read-only) and mines its obligations. */
export function loadObligations(projectRoot: string, structure: GraphStructure): Obligation[] {
  const out: Obligation[] = [];
  for (const id of structure.allAgents()) {
    const rel = structure.nodePath(id);
    if (!rel) continue;
    const file = resolve(join(projectRoot, rel));
    try {
      if (!existsSync(file) || statSync(file).size > MAX_AGENT_FILE_BYTES) continue;
      const name = structure.nodeName(id);
      const declared = { skills: structure.declaredSkills(name).map((s) => structure.nodeName(s)), delegations: structure.declaredDelegations(name).map((d) => structure.nodeName(d)) };
      if (declared.skills.length + declared.delegations.length === 0) continue;
      for (const o of mineObligations(stripFrontmatter(readFileSync(file, 'utf-8')), declared)) out.push({ agent: id, ...o });
    } catch {
      // an unreadable instruction file just yields no obligations
    }
  }
  return out;
}

// ---------- lookup used by the rules ----------

export interface Requirement {
  kind: 'skill' | 'delegation' | 'tool' | 'forbid-tool';
  target: string;
  source: 'instructions' | 'config';
  evidence?: string;
  /** Does this tool call satisfy (or, for `forbid-tool`, violate) the requirement? */
  matches(call: ToolCall): boolean;
}

export interface ExpectLookup {
  requirementsFor(agentName: string): Requirement[];
  /** Expected first-appearance order of the workflow stages. */
  stages?: string[];
  /** Is the work validated after the last write? Absent = not configured, the rule stays silent. */
  validateAfterWrite?: { validators: string[]; isWriter(call: ToolCall): boolean; isValidator(call: ToolCall): boolean };
}

const norm = (s: string): string => s.trim().toLowerCase();

const DEFAULT_WRITERS = ['write', 'edit', 'multiedit', 'patch', 'apply_patch'];

function buildValidateAfterWrite(cfg: { writers?: string[]; validators: string[] }, sameAgent: (call: ToolCall, target: string) => boolean): NonNullable<ExpectLookup['validateAfterWrite']> {
  const writers = (cfg.writers && cfg.writers.length > 0 ? cfg.writers : DEFAULT_WRITERS).map(norm);
  return {
    validators: cfg.validators,
    isWriter: (c) => c.status !== 'error' && writers.includes(norm(c.tool)),
    // a validator is a subagent by name, a tool by name, or a shell command containing the text
    isValidator: (c) => cfg.validators.some((v) => sameAgent(c, v) || norm(c.tool) === norm(v) || (c.tool === 'bash' && c.inputText.toLowerCase().includes(norm(v)))),
  };
}

export function buildExpectLookup(structure: GraphStructure | undefined, mined: Obligation[], config: ExpectConfig): ExpectLookup {
  const agentKey = (name: string): string => structure?.agentId(name) ?? norm(name);
  const sameSkill = (call: ToolCall, target: string): boolean => {
    if (call.tool !== 'skill' || !call.skill) return false;
    const a = structure?.skillId(call.skill);
    const b = structure?.skillId(target);
    return a !== undefined && b !== undefined ? a === b : norm(short(call.skill)) === norm(short(target));
  };
  const sameAgent = (call: ToolCall, target: string): boolean => {
    if (call.tool !== 'task' || !call.subagent) return false;
    const a = structure?.agentId(call.subagent);
    const b = structure?.agentId(target);
    return a !== undefined && b !== undefined ? a === b : norm(short(call.subagent)) === norm(short(target));
  };
  const byAgent = new Map<string, Requirement[]>();
  const add = (agent: string, r: Requirement): void => {
    const list = byAgent.get(agent) ?? [];
    if (!list.some((x) => x.kind === r.kind && norm(x.target) === norm(r.target))) list.push(r);
    byAgent.set(agent, list);
  };
  for (const [name, rules] of Object.entries(config.agents ?? {})) {
    const key = agentKey(name);
    for (const t of rules.requireSkills ?? []) add(key, { kind: 'skill', target: t, source: 'config', matches: (c) => sameSkill(c, t) });
    for (const t of rules.requireDelegations ?? []) add(key, { kind: 'delegation', target: t, source: 'config', matches: (c) => sameAgent(c, t) });
    for (const t of rules.requireTools ?? []) add(key, { kind: 'tool', target: t, source: 'config', matches: (c) => norm(c.tool) === norm(t) });
    for (const t of rules.forbidTools ?? []) add(key, { kind: 'forbid-tool', target: t, source: 'config', matches: (c) => norm(c.tool) === norm(t) });
  }
  if (config.mineInstructions !== false) {
    for (const o of mined) {
      add(o.agent, o.kind === 'skill'
        ? { kind: 'skill', target: o.target, source: 'instructions', evidence: o.evidence, matches: (c) => sameSkill(c, o.target) }
        : { kind: 'delegation', target: o.target, source: 'instructions', evidence: o.evidence, matches: (c) => sameAgent(c, o.target) });
    }
  }
  return {
    requirementsFor: (agentName) => byAgent.get(agentKey(agentName)) ?? [],
    ...(config.stages && config.stages.length > 0 ? { stages: config.stages } : {}),
    ...(config.validateAfterWrite ? { validateAfterWrite: buildValidateAfterWrite(config.validateAfterWrite, sameAgent) } : {}),
  };
}
