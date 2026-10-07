import type { ExpectLookup } from './expect.js';
import { applyTriage, type TriageEntry } from './triage.js';
import { buildAdvice, type AdviceSummary, type PriceTable } from './advice.js';
import type { AtlasGraph } from 'opencode-atlas';
import { DEFAULT_THRESHOLDS, RULE_BY_ID, type Finding, type Severity, type SessionThresholds } from './findings.js';
import { structureFromGraph, type GraphStructure } from './link.js';
import { EMPTY_TOKENS, MAX_SESSIONS_PER_ANALYSIS, addTokens, totalTokens, type Session, type TokenCounts, type ToolCall, type Turn } from './model.js';
import { runRules } from './rules.js';
import { stageBefore } from './stage.js';
import { median } from './util.js';

/** One entry of a session's timeline (what happened, in which order, at which stage, how much it cost). */
export interface TimelineEvent {
  seq: number;
  sessionId: string;
  turnIndex: number;
  kind: 'user' | 'assistant' | 'tool';
  label: string;
  agent?: string;
  stage?: string;
  /** ms from the session start; missing when the export has no timestamps. */
  startMs?: number;
  durationMs?: number;
  tokens?: TokenCounts;
  tokensEstimated?: boolean;
  costUsd?: number;
  tool?: string;
  subagent?: string;
  status?: string;
  childSessionId?: string;
  /** First characters of the text (user / assistant) — rendered as plain text only. */
  preview?: string;
  findingIds: string[];
}

export interface SessionReport {
  id: string;
  title: string;
  /** Name given by the user, when set. */
  label?: string;
  tags?: string[];
  /** When the record was imported (epoch ms). */
  importedAt?: number;
  source: Session['source'];
  role: 'root' | 'child';
  /** 0 = the conversation with the human, 1 = a subagent of it, 2 = a subagent of a subagent ... */
  depth: number;
  parentId?: string;
  agent?: string;
  model?: string;
  createdAt?: number;
  updatedAt?: number;
  totals: Session['totals'];
  /** Sum of the assistant turns’ durations (time agents worked, delegations included) — `totals.durationMs` is wall-clock incl. human waiting. */
  agentMs: number;
  /** This session plus every loaded descendant. */
  withChildren: { tokens: TokenCounts; cost: number; durationMs: number; sessions: number; tokensEstimated: boolean };
  /** Child sessions the tool calls refer to, and whether they were imported. */
  children: Array<{ id: string; loaded: boolean; subagent?: string }>;
  warnings: string[];
  timeline: TimelineEvent[];
  findingIds: string[];
}

export interface AgentStat {
  agent: string;
  nodeId?: string;
  sessions: number;
  turns: number;
  toolCalls: number;
  tokens: TokenCounts;
  cost: number;
  /** Time spent by this agent itself: assistant turn time minus the time spent waiting on its delegations. */
  selfMs: number;
  findings: number;
}

export interface DelegationStat {
  from: string;
  to: string;
  count: number;
  failed: number;
  totalMs: number;
  avgMs: number;
  /** Real tokens/cost when the child sessions were imported; 0 otherwise (see `measured`). */
  tokens: number;
  cost: number;
  measured: number;
  sessions: number;
  /** Whether the graph declares this delegation (undefined without a graph). */
  declared?: boolean;
  unknown?: boolean;
}

export interface StageStat {
  stage: string;
  turns: number;
  tokens: TokenCounts;
  cost: number;
  ms: number;
}

export interface ToolStat {
  tool: string;
  calls: number;
  errors: number;
  totalMs: number;
  outputChars: number;
}

export interface RuleStat {
  rule: string;
  category: string;
  severity: Severity;
  count: number;
  /** Root sessions in which it appears. */
  sessions: number;
  impactTokens: number;
  impactMs: number;
}

export interface AnalysisResult {
  generatedAt: string;
  /** Findings removed because the architect dismissed that kind of finding (false alarms). */
  suppressed: number;
  /** Root sessions analysed (≤ MAX_SESSIONS_PER_ANALYSIS); children come on top of them. */
  rootCount: number;
  graphAvailable: boolean;
  sessions: SessionReport[];
  findings: Finding[];
  /** Savings and speed suggestions with their estimated gain (S26). */
  advice: AdviceSummary;
  aggregate: {
    totals: { tokens: TokenCounts; cost: number; durationMs: number; agentMs: number; turns: number; toolCalls: number; tokensEstimated: boolean };
    agents: AgentStat[];
    delegations: DelegationStat[];
    stages: StageStat[];
    tools: ToolStat[];
    rules: RuleStat[];
    outliers: string[];
    coverage: { childrenReferenced: number; childrenLoaded: number };
  };
}

export interface AnalyzeOptions {
  /** Expected behaviour (S25d): required steps per agent, stage order. */
  expect?: ExpectLookup;
  /** Triage decisions (S25a): dismissed kinds of finding are removed, accepted ones are marked. */
  triage?: TriageEntry[];
  graph?: AtlasGraph;
  thresholds?: Partial<SessionThresholds>;
  /** Optional price table (USD per million tokens, per model) so advice can also speak about money. */
  prices?: PriceTable;
  now?: () => string;
}

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
const preview = (text: string, max = 240): string => (text.length <= max ? text : `${text.slice(0, max)}…`);

function rootsOf(sessions: Session[]): Session[] {
  const ids = new Set(sessions.map((s) => s.id));
  const referenced = new Set<string>();
  for (const s of sessions) for (const c of s.children) referenced.add(c);
  return sessions.filter((s) => !referenced.has(s.id) && !(s.parentSessionId && ids.has(s.parentSessionId)));
}

function descendants(root: Session, byId: ReadonlyMap<string, Session>): Session[] {
  const out: Session[] = [];
  const seen = new Set<string>([root.id]);
  const walk = (s: Session): void => {
    for (const id of s.children) {
      const child = byId.get(id);
      if (child && !seen.has(child.id)) {
        seen.add(child.id);
        out.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return out;
}

function buildTimeline(session: Session, findings: Finding[]): TimelineEvent[] {
  const byTurn = new Map<string, string[]>();
  for (const f of findings) {
    if (f.turnIndex === undefined) continue;
    const key = `${f.turnIndex}:${f.callId ?? ''}`;
    (byTurn.get(key) ?? byTurn.set(key, []).get(key)!).push(f.id);
    for (const r of f.related ?? []) if (r !== f.turnIndex) (byTurn.get(`${r}:`) ?? byTurn.set(`${r}:`, []).get(`${r}:`)!).push(f.id);
  }
  const start = session.createdAt ?? session.turns.find((t) => t.createdAt !== undefined)?.createdAt;
  let cursor = 0; // fallback clock for exports without timestamps
  const events: TimelineEvent[] = [];
  const push = (e: Omit<TimelineEvent, 'seq' | 'sessionId' | 'findingIds'> & { findingKey: string }): void => {
    const { findingKey, ...rest } = e;
    events.push({ ...rest, seq: events.length, sessionId: session.id, findingIds: byTurn.get(findingKey) ?? [] });
  };
  for (const t of session.turns) {
    const turnStart = t.createdAt !== undefined && start !== undefined ? t.createdAt - start : cursor;
    if (t.role === 'user') {
      push({ turnIndex: t.index, kind: 'user', label: 'user', ...(t.stage ? { stage: stageBefore(session.turns, t.index) ?? t.stage } : {}), startMs: turnStart, preview: preview(t.text), findingKey: `${t.index}:` });
      continue;
    }
    push({
      turnIndex: t.index,
      kind: 'assistant',
      label: t.agent ?? 'assistant',
      ...(t.agent ? { agent: t.agent } : {}),
      ...(t.stage ? { stage: t.stage } : {}),
      startMs: turnStart,
      ...(t.durationMs !== undefined ? { durationMs: t.durationMs } : {}),
      ...(t.tokens ? { tokens: t.tokens, tokensEstimated: t.tokensEstimated } : {}),
      ...(t.cost !== undefined ? { costUsd: t.cost } : {}),
      ...(t.finish ? { status: t.finish } : {}),
      preview: preview(t.text),
      findingKey: `${t.index}:`,
    });
    const stage = stageBefore(session.turns, t.index);
    for (const c of t.toolCalls) {
      const callStart = c.startedAt !== undefined && start !== undefined ? c.startedAt - start : turnStart;
      push({
        turnIndex: t.index,
        kind: 'tool',
        label: c.subagent ? `→ ${c.subagent}` : c.tool,
        ...(t.agent ? { agent: t.agent } : {}),
        ...(stage ? { stage } : {}),
        startMs: callStart,
        ...(c.durationMs !== undefined ? { durationMs: c.durationMs } : {}),
        tool: c.tool,
        ...(c.subagent ? { subagent: c.subagent } : {}),
        status: c.status,
        ...(c.childSessionId ? { childSessionId: c.childSessionId } : {}),
        preview: preview(c.title ?? c.inputText, 160),
        findingKey: `${t.index}:${c.id}`,
      });
    }
    cursor = turnStart + (t.durationMs ?? 0);
  }
  return events;
}

function selfMs(turn: Turn): number {
  if (turn.durationMs === undefined) return 0;
  const waiting = turn.toolCalls.reduce((n, c) => n + (c.tool === 'task' ? (c.durationMs ?? 0) : 0), 0);
  return Math.max(0, turn.durationMs - waiting);
}

/** Root sessions an agent must have run in before “declared but never used” is a verdict rather than a coincidence. */
export const MIN_ROOTS_FOR_UNUSED = 2;

/**
 * Child sessions (a subagent's work) carry no `phase:` line of their own: every turn without a stage inherits the stage the parent was
 * in when it made the delegation, so “what happened at which stage” also covers the subagents. Returns clones; inputs are untouched.
 */
function withInheritedStages(roots: Session[], byId: ReadonlyMap<string, Session>): Map<string, Session> {
  const out = new Map<string, Session>();
  const visit = (s: Session, inherited: string | undefined): void => {
    const withStage = inherited ? { ...s, turns: s.turns.map((t) => (t.stage ? t : { ...t, stage: inherited })) } : s;
    out.set(s.id, withStage);
    for (const t of s.turns) {
      for (const c of t.toolCalls) {
        const child = c.childSessionId ? byId.get(c.childSessionId) : undefined;
        if (child && !out.has(child.id)) visit(child, stageBefore(withStage.turns, t.index) ?? inherited);
      }
    }
  };
  for (const r of roots) visit(r, undefined);
  return out;
}

/** Findings that need several sessions to be credible: declared but never used skills / delegations. */
function aggregateStructureFindings(sessions: Session[], structure: GraphStructure, rootOf: (sessionId: string) => string): Finding[] {
  const ran = new Map<string, { id: string; name: string; turns: number; sessions: Set<string>; first: Session }>();
  const loadedSkills = new Map<string, Set<string>>();
  const delegated = new Map<string, Set<string>>();
  for (const s of sessions) {
    for (const t of s.turns) {
      if (t.role !== 'assistant' || !t.agent) continue;
      const id = structure.agentId(t.agent);
      if (!id) continue;
      const entry = ran.get(id) ?? ran.set(id, { id, name: t.agent, turns: 0, sessions: new Set(), first: s }).get(id)!;
      entry.turns++;
      entry.sessions.add(rootOf(s.id));
      for (const c of t.toolCalls) {
        const skill = c.tool === 'skill' ? c.skill : /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md/i.exec(String(c.input['filePath'] ?? c.input['path'] ?? ''))?.[1];
        const sid = skill ? structure.skillId(skill) : undefined;
        if (sid) (loadedSkills.get(id) ?? loadedSkills.set(id, new Set()).get(id)!).add(sid);
        const to = c.subagent ? structure.agentId(c.subagent) : undefined;
        if (to) (delegated.get(id) ?? delegated.set(id, new Set()).get(id)!).add(to);
      }
    }
  }
  const out: Finding[] = [];
  for (const a of ran.values()) {
    if (a.sessions.size < MIN_ROOTS_FOR_UNUSED) continue; // one flow proves nothing: the agent may legitimately not need the skill / delegation there
    const where = `ran ${a.turns} turn(s) across ${a.sessions.size} separate sessions`;
    for (const skillId of structure.declaredSkills(a.name)) {
      if (loadedSkills.get(a.id)?.has(skillId)) continue;
      out.push(aggregateFinding('skill-never-loaded', a, `${structure.nodeName(a.id)} never loaded ${structure.nodeName(skillId)}`, `${structure.nodeName(a.id)} declares the skill ${structure.nodeName(skillId)} but ${where} without loading it.`, structure));
    }
    for (const toId of structure.declaredDelegations(a.name)) {
      if (delegated.get(a.id)?.has(toId)) continue;
      out.push(aggregateFinding('declared-delegation-unused', a, `${structure.nodeName(a.id)} never delegated to ${structure.nodeName(toId)}`, `${structure.nodeName(a.id)} declares a delegation to ${structure.nodeName(toId)} but ${where} without making it.`, structure));
    }
  }
  return out;
}

function aggregateFinding(rule: string, a: { id: string; name: string; first: Session }, title: string, detail: string, structure: GraphStructure): Finding {
  const info = RULE_BY_ID.get(rule)!;
  const path = structure.nodePath(a.id);
  return { id: `${rule}:*:${a.id}:${title}`, rule, category: info.category, severity: info.severity, sessionId: a.first.id, agent: a.name, title, detail, ...(path ? { evidence: path } : {}), recommendation: info.recommendation };
}

export function analyzeSessions(sessions: Session[], options: AnalyzeOptions = {}): AnalysisResult {
  const thresholds: SessionThresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const roots = rootsOf(sessions);
  if (roots.length > MAX_SESSIONS_PER_ANALYSIS) throw new Error(`at most ${MAX_SESSIONS_PER_ANALYSIS} sessions can be analysed together (got ${roots.length}) — choose fewer`);
  const structure = options.graph ? structureFromGraph(options.graph) : undefined;

  // Only the roots and their loaded descendants take part; stray children without a root are analysed as roots too.
  const included = new Map<string, Session>();
  const roleOf = new Map<string, { role: 'root' | 'child'; parentId?: string; depth: number }>();
  for (const r of roots) {
    included.set(r.id, r);
    roleOf.set(r.id, { role: 'root', depth: 0 });
    const walk = (s: Session, depth: number): void => {
      for (const id of s.children) {
        const child = byId.get(id);
        if (child && !included.has(child.id)) {
          included.set(child.id, child);
          roleOf.set(child.id, { role: 'child', parentId: s.id, depth: depth + 1 });
          walk(child, depth + 1);
        }
      }
    };
    walk(r, 0);
  }
  const staged = withInheritedStages(roots, byId);
  const all = [...included.values()].map((s) => staged.get(s.id) ?? s);
  const rootOfSession = (id: string): string => {
    let cur = id;
    for (let i = 0; i < 20; i++) {
      const parent = roleOf.get(cur)?.parentId;
      if (!parent) return cur;
      cur = parent;
    }
    return cur;
  };

  const findings: Finding[] = [];
  for (const s of all) findings.push(...runRules(s, byId, structure, thresholds, roleOf.get(s.id)!.role === 'root', options.expect));
  if (structure) findings.push(...aggregateStructureFindings(all, structure, rootOfSession));
  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.sessionId.localeCompare(b.sessionId) || (a.turnIndex ?? 1e9) - (b.turnIndex ?? 1e9));
  const triaged = applyTriage(findings, options.triage ?? []);
  findings.length = 0;
  findings.push(...triaged.kept);

  const reports: SessionReport[] = all.map((s) => {
    const own = findings.filter((f) => f.sessionId === s.id);
    const kids = descendants(s, byId);
    const withChildren = {
      tokens: kids.reduce((t, k) => addTokens(t, k.totals.tokens), s.totals.tokens),
      cost: kids.reduce((n, k) => n + k.totals.cost, s.totals.cost),
      durationMs: s.totals.durationMs,
      sessions: 1 + kids.length,
      tokensEstimated: s.totals.tokensEstimated || kids.some((k) => k.totals.tokensEstimated),
    };
    const subagentOf = new Map<string, string>();
    for (const t of s.turns) for (const c of t.toolCalls) if (c.childSessionId && c.subagent) subagentOf.set(c.childSessionId, c.subagent);
    const role = roleOf.get(s.id)!;
    return {
      id: s.id,
      title: s.title,
      ...(s.label ? { label: s.label } : {}),
      ...(s.tags?.length ? { tags: s.tags } : {}),
      ...(s.importedAt !== undefined ? { importedAt: s.importedAt } : {}),
      source: s.source,
      role: role.role,
      depth: role.depth,
      ...(role.parentId ? { parentId: role.parentId } : {}),
      ...(s.agent ? { agent: s.agent } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.createdAt !== undefined ? { createdAt: s.createdAt } : {}),
      ...(s.updatedAt !== undefined ? { updatedAt: s.updatedAt } : {}),
      totals: s.totals,
      agentMs: s.turns.reduce((n, t) => n + (t.role === 'assistant' ? t.durationMs ?? 0 : 0), 0),
      withChildren,
      children: s.children.map((id) => ({ id, loaded: byId.has(id), ...(subagentOf.has(id) ? { subagent: subagentOf.get(id)! } : {}) })),
      warnings: s.warnings,
      timeline: buildTimeline(s, own),
      findingIds: own.map((f) => f.id),
    };
  });

  // ----- aggregate -----
  const findingCount = new Map<string, number>();
  for (const f of findings) if (f.agent) findingCount.set(f.agent, (findingCount.get(f.agent) ?? 0) + 1);
  const agents = new Map<string, AgentStat>();
  const stages = new Map<string, StageStat>();
  const tools = new Map<string, ToolStat>();
  const delegations = new Map<string, DelegationStat & { sessionIds: Set<string> }>();
  let totalsTokens = EMPTY_TOKENS;
  let totalsCost = 0;
  let totalsMs = 0;
  let totalsAgentMs = 0;
  let totalsTurns = 0;
  let totalsCalls = 0;
  let estimated = false;
  let childrenReferenced = 0;
  let childrenLoaded = 0;

  for (const s of all) {
    if (roleOf.get(s.id)!.role === 'root') {
      totalsMs += s.totals.durationMs;
      totalsAgentMs += s.turns.reduce((n, t) => n + (t.role === 'assistant' ? t.durationMs ?? 0 : 0), 0);
    }
    totalsTokens = addTokens(totalsTokens, s.totals.tokens);
    totalsCost += s.totals.cost;
    totalsTurns += s.totals.turns;
    totalsCalls += s.totals.toolCalls;
    estimated ||= s.totals.tokensEstimated;
    for (const id of s.children) {
      childrenReferenced++;
      if (byId.has(id)) childrenLoaded++;
    }
    for (const t of s.turns) {
      if (t.role !== 'assistant') continue;
      const name = t.agent ?? '(unknown)';
      const a = agents.get(name) ?? agents.set(name, { agent: name, ...(structure?.agentId(name) ? { nodeId: structure.agentId(name)! } : {}), sessions: 0, turns: 0, toolCalls: 0, tokens: EMPTY_TOKENS, cost: 0, selfMs: 0, findings: findingCount.get(name) ?? 0 }).get(name)!;
      a.turns++;
      a.toolCalls += t.toolCalls.length;
      a.tokens = addTokens(a.tokens, t.tokens);
      a.cost += t.cost ?? 0;
      a.selfMs += selfMs(t);
      const key = t.stage ?? '(no stage)';
      const st = stages.get(key) ?? stages.set(key, { stage: key, turns: 0, tokens: EMPTY_TOKENS, cost: 0, ms: 0 }).get(key)!;
      st.turns++;
      st.tokens = addTokens(st.tokens, t.tokens);
      st.cost += t.cost ?? 0;
      st.ms += selfMs(t);
      for (const c of t.toolCalls) {
        const ts = tools.get(c.tool) ?? tools.set(c.tool, { tool: c.tool, calls: 0, errors: 0, totalMs: 0, outputChars: 0 }).get(c.tool)!;
        ts.calls++;
        if (c.status === 'error') ts.errors++;
        ts.totalMs += c.durationMs ?? 0;
        ts.outputChars += c.outputChars;
        if (c.tool === 'task' && c.subagent) {
          const dk = `${name}→${c.subagent}`;
          const d = delegations.get(dk) ?? delegations.set(dk, { from: name, to: c.subagent, count: 0, failed: 0, totalMs: 0, avgMs: 0, tokens: 0, cost: 0, measured: 0, sessions: 0, sessionIds: new Set() }).get(dk)!;
          d.count++;
          d.sessionIds.add(s.id);
          if (c.status === 'error' || /<task id="[^"]*" state="(?!completed)/.test(c.outputText)) d.failed++;
          d.totalMs += c.durationMs ?? 0;
          const child = c.childSessionId ? byId.get(c.childSessionId) : undefined;
          if (child) {
            d.tokens += totalTokens(child.totals.tokens);
            d.cost += child.totals.cost;
            d.measured++;
          }
          if (structure) {
            d.unknown = !structure.hasAgent(c.subagent);
            d.declared = !d.unknown && structure.hasAgent(name) ? structure.declaresDelegation(name, c.subagent) : undefined;
          }
        }
      }
    }
  }
  for (const a of agents.values()) a.sessions = all.filter((s) => s.turns.some((t) => t.role === 'assistant' && (t.agent ?? '(unknown)') === a.agent)).length;
  const delegationList: DelegationStat[] = [...delegations.values()].map(({ sessionIds, ...d }) => ({ ...d, sessions: sessionIds.size, avgMs: d.count ? d.totalMs / d.count : 0 })).sort((x, y) => y.count - x.count);

  const ruleStats = new Map<string, RuleStat & { sessionIds: Set<string> }>();
  for (const f of findings) {
    const r = ruleStats.get(f.rule) ?? ruleStats.set(f.rule, { rule: f.rule, category: f.category, severity: f.severity, count: 0, sessions: 0, impactTokens: 0, impactMs: 0, sessionIds: new Set() }).get(f.rule)!;
    r.count++;
    r.sessionIds.add(roleOf.get(f.sessionId)?.parentId ?? f.sessionId);
    if (SEVERITY_RANK[f.severity] < SEVERITY_RANK[r.severity]) r.severity = f.severity;
    r.impactTokens += f.impact?.tokens ?? 0;
    r.impactMs += f.impact?.ms ?? 0;
  }
  const rules: RuleStat[] = [...ruleStats.values()].map(({ sessionIds, ...r }) => ({ ...r, sessions: sessionIds.size })).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.sessions - a.sessions || b.count - a.count);

  const rootReports = reports.filter((r) => r.role === 'root');
  const outliers: string[] = [];
  if (rootReports.length >= 3) {
    const medCost = median(rootReports.map((r) => r.withChildren.cost));
    const medMs = median(rootReports.map((r) => r.withChildren.durationMs));
    const medTok = median(rootReports.map((r) => totalTokens(r.withChildren.tokens)));
    for (const r of rootReports) {
      if (medCost > 0 && r.withChildren.cost > medCost * 2) outliers.push(`${r.title}: cost $${r.withChildren.cost.toFixed(4)} is ${(r.withChildren.cost / medCost).toFixed(1)}× the median`);
      if (medMs > 0 && r.withChildren.durationMs > medMs * 2) outliers.push(`${r.title}: ${(r.withChildren.durationMs / 1000).toFixed(0)} s is ${(r.withChildren.durationMs / medMs).toFixed(1)}× the median`);
      if (medTok > 0 && totalTokens(r.withChildren.tokens) > medTok * 2) outliers.push(`${r.title}: ${(totalTokens(r.withChildren.tokens) / 1000).toFixed(0)}k tokens is ${(totalTokens(r.withChildren.tokens) / medTok).toFixed(1)}× the median`);
    }
  }

  return {
    suppressed: triaged.suppressed.length,
    generatedAt: (options.now ?? (() => new Date().toISOString()))(),
    rootCount: rootReports.length,
    graphAvailable: structure !== undefined,
    sessions: reports,
    findings,
    advice: buildAdvice(all, findings, { thresholds, ...(options.prices ? { prices: options.prices } : {}) }),
    aggregate: {
      totals: { tokens: totalsTokens, cost: totalsCost, durationMs: totalsMs, agentMs: totalsAgentMs, turns: totalsTurns, toolCalls: totalsCalls, tokensEstimated: estimated },
      agents: [...agents.values()].sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens)),
      delegations: delegationList,
      stages: [...stages.values()],
      tools: [...tools.values()].sort((a, b) => b.calls - a.calls),
      rules,
      outliers,
      coverage: { childrenReferenced, childrenLoaded },
    },
  };
}

export type { ToolCall };
