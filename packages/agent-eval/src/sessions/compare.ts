import type { AnalysisResult, SessionReport } from './analyze.js';
import type { Session } from './model.js';
import { totalTokens } from './model.js';
import { median } from './util.js';

/**
 * Comparing sessions (S25c): which recorded runs are alike, where their paths part, and what changed between groups of runs
 * (before / after an edit of an agent, several runs of one task, different agents on one task).
 *
 * Pure functions over parsed sessions and an AnalysisResult — no I/O. "Similar" is computed, never declared: the first user
 * message, the path of agents / skills / delegations / tools, and the stages. The root agent is a dimension of the comparison,
 * not a condition of it, so different agents can be set against each other on the same task.
 */

// ---------- path ----------

export interface PathStep {
  /** `agent:<name>` (an agent starts working), `stage:<name>` (the orchestrator enters a stage), `task→<subagent>`, `skill:<name>`, or a tool name. */
  key: string;
  /** Consecutive repeats are collapsed. */
  count: number;
}

export const MAX_PATH_STEPS = 400;

/** The execution path of a root session: agents, delegations (with the subagent session inlined), skills and tools, in order. */
export function pathOf(root: Session, byId: ReadonlyMap<string, Session>): PathStep[] {
  const steps: PathStep[] = [];
  const push = (key: string): void => {
    const last = steps.at(-1);
    if (last?.key === key) last.count++;
    else steps.push({ key, count: 1 });
  };
  const seen = new Set<string>();
  const walk = (s: Session): void => {
    if (seen.has(s.id) || steps.length > MAX_PATH_STEPS) return;
    seen.add(s.id);
    let agent: string | undefined;
    let stage: string | undefined;
    for (const turn of s.turns) {
      if (turn.role !== 'assistant') continue;
      if (turn.stage && turn.stage !== stage && s === root) {
        stage = turn.stage;
        push(`stage:${stage}`);
      }
      if (turn.agent && turn.agent !== agent) {
        agent = turn.agent;
        push(`agent:${agent}`);
      }
      for (const call of turn.toolCalls) {
        if (call.tool === 'task') {
          push(`task→${call.subagent ?? '?'}`);
          const child = call.childSessionId ? byId.get(call.childSessionId) : undefined;
          if (child) walk(child);
        } else if (call.tool === 'skill') push(`skill:${call.skill ?? '?'}`);
        else push(call.tool);
      }
    }
  };
  walk(root);
  return steps.slice(0, MAX_PATH_STEPS);
}

export type PathOp = { op: 'same'; key: string; a: number; b: number } | { op: 'onlyA'; key: string; a: number } | { op: 'onlyB'; key: string; b: number };

/** Longest-common-subsequence alignment of two paths (by step key). */
export function alignPaths(a: PathStep[], b: PathStep[]): { ops: PathOp[]; divergenceAt?: number; sameShare: number } {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i]!.key === b[j]!.key ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ops: PathOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i]!.key === b[j]!.key) { ops.push({ op: 'same', key: a[i]!.key, a: a[i]!.count, b: b[j]!.count }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ op: 'onlyA', key: a[i]!.key, a: a[i]!.count }); i++; }
    else { ops.push({ op: 'onlyB', key: b[j]!.key, b: b[j]!.count }); j++; }
  }
  for (; i < n; i++) ops.push({ op: 'onlyA', key: a[i]!.key, a: a[i]!.count });
  for (; j < m; j++) ops.push({ op: 'onlyB', key: b[j]!.key, b: b[j]!.count });
  const divergence = ops.findIndex((o) => o.op !== 'same');
  const common = dp[0]![0]!;
  return { ops, ...(divergence >= 0 ? { divergenceAt: divergence } : {}), sameShare: n + m === 0 ? 1 : (2 * common) / (n + m) };
}

// ---------- similarity ----------

export interface Signature {
  id: string;
  agent?: string;
  words: Set<string>;
  path: PathStep[];
  stages: Set<string>;
}

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

function jaccard<T>(a: Set<T>, b: Set<T>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function signatureOf(root: Session, byId: ReadonlyMap<string, Session>): Signature {
  const firstUser = root.turns.find((t) => t.role === 'user')?.text ?? '';
  const stages = new Set<string>();
  for (const t of root.turns) if (t.stage) stages.add(t.stage);
  return { id: root.id, ...(root.agent ? { agent: root.agent } : {}), words: wordsOf(firstUser), path: pathOf(root, byId), stages };
}

export interface Similarity {
  score: number;
  reasons: string[];
}

/** 0..1: first request 50 %, path 30 %, stages 10 %, same root agent 10 % (shares are re-balanced when a part is empty). */
export function similarity(a: Signature, b: Signature): Similarity {
  const parts: Array<{ weight: number; value: number; reason: string }> = [];
  if (a.words.size > 0 && b.words.size > 0) {
    const v = jaccard(a.words, b.words);
    parts.push({ weight: 0.5, value: v, reason: `${Math.round(v * 100)}% shared words in the first request` });
  }
  if (a.path.length > 0 && b.path.length > 0) {
    const v = alignPaths(a.path, b.path).sameShare;
    parts.push({ weight: 0.3, value: v, reason: `${Math.round(v * 100)}% of the path in common` });
  }
  if (a.stages.size > 0 || b.stages.size > 0) {
    const v = jaccard(a.stages, b.stages);
    parts.push({ weight: 0.1, value: v, reason: `${Math.round(v * 100)}% shared stages` });
  }
  if (a.agent && b.agent) parts.push({ weight: 0.1, value: a.agent === b.agent ? 1 : 0, reason: a.agent === b.agent ? 'same root agent' : 'different root agents' });
  const total = parts.reduce((n, p) => n + p.weight, 0);
  if (total === 0) return { score: 0, reasons: ['nothing to compare'] };
  return { score: parts.reduce((n, p) => n + p.weight * p.value, 0) / total, reasons: parts.map((p) => p.reason) };
}

export const SIMILAR_THRESHOLD = 0.45;

/** Groups of roots that look like the same task (average linkage, greedy); singletons are returned as groups of one. */
export function clusterSignatures(sigs: Signature[], threshold = SIMILAR_THRESHOLD): string[][] {
  const clusters: Signature[][] = [];
  for (const s of sigs) {
    let best: { c: Signature[]; avg: number } | undefined;
    for (const c of clusters) {
      const avg = c.reduce((n, o) => n + similarity(s, o).score, 0) / c.length;
      if (avg >= threshold && (!best || avg > best.avg)) best = { c, avg };
    }
    if (best) best.c.push(s);
    else clusters.push([s]);
  }
  return clusters.map((c) => c.map((s) => s.id));
}

// ---------- comparison ----------

export interface Metrics {
  turns: number;
  toolCalls: number;
  tokens: number;
  freshTokens: number;
  agentMs: number;
  wallMs: number;
  delegations: number;
  findings: number;
}

export interface CompareColumnInput {
  name: string;
  /** Root session ids of this column (one = a session, several = a group, e.g. a tag). */
  ids: string[];
}

export interface CompareColumn {
  name: string;
  ids: string[];
  /** The session shown in path diffs: the one whose token total is closest to the column median. */
  representative: string;
  /** Median over the column's sessions. */
  metrics: Metrics;
  /** Per rule: how many of the column's sessions have it. */
  rules: Record<string, number>;
  /** Median tokens per stage / per agent. */
  stageTokens: Record<string, number>;
  agentTokens: Record<string, number>;
  /** Per path step: the share of the column's sessions that contain it (0..1). */
  stepShare: Record<string, number>;
}

export interface PeerDeviation {
  sessionId: string;
  step: string;
  /** Share of the other sessions of the group that have this step. */
  presence: number;
  group: string[];
}

export interface CompareResult {
  columns: CompareColumn[];
  /** Root ids in the order of `matrix` rows / columns. */
  roots: string[];
  matrix: number[][];
  /** The first column's representative against every other column's. */
  pathDiffs: Array<{ column: string; a: string; b: string; ops: PathOp[]; divergenceAt?: number; sameShare: number; truncated: boolean }>;
  /** Groups of the compared roots that look like one task. */
  groups: string[][];
  /** Steps most similar sessions have and this one skipped (needs a group of at least MIN_PEERS). */
  deviations: PeerDeviation[];
  note?: string;
}

export const MIN_PEERS = 4;
export const PEER_PRESENCE = 0.7;

const flatSum = (r: SessionReport[], f: (s: SessionReport) => number): number => r.reduce((n, s) => n + f(s), 0);

function familyOf(rootId: string, analysis: AnalysisResult): SessionReport[] {
  const members = new Map(analysis.sessions.map((s) => [s.id, s]));
  const root = members.get(rootId);
  if (!root) return [];
  const out = [root];
  const seen = new Set([rootId]);
  for (let i = 0; i < out.length; i++) for (const s of analysis.sessions) if (s.parentId === out[i]!.id && !seen.has(s.id)) { seen.add(s.id); out.push(s); }
  return out;
}

function metricsOf(rootId: string, analysis: AnalysisResult, findingCount: number): { metrics: Metrics; stage: Map<string, number>; agent: Map<string, number> } {
  const family = familyOf(rootId, analysis);
  const root = family[0];
  const stage = new Map<string, number>();
  const agent = new Map<string, number>();
  for (const s of family) {
    for (const e of s.timeline) {
      if (e.kind !== 'assistant' || !e.tokens) continue;
      const t = totalTokens(e.tokens);
      stage.set(e.stage ?? '(no stage)', (stage.get(e.stage ?? '(no stage)') ?? 0) + t);
      if (e.agent) agent.set(e.agent, (agent.get(e.agent) ?? 0) + t);
    }
  }
  const tokens = root ? totalTokens(root.withChildren.tokens) : 0;
  const t = root?.withChildren.tokens;
  return {
    stage,
    agent,
    metrics: {
      turns: flatSum(family, (s) => s.totals.turns),
      toolCalls: flatSum(family, (s) => s.totals.toolCalls),
      tokens,
      freshTokens: t ? t.input + t.output + t.reasoning + t.cacheWrite : 0,
      agentMs: flatSum(family, (s) => s.agentMs),
      wallMs: root?.totals.durationMs ?? 0,
      delegations: flatSum(family, (s) => s.timeline.filter((e) => e.kind === 'tool' && !!e.subagent).length),
      findings: findingCount,
    },
  };
}

const rootOfFinding = (sessionId: string, analysis: AnalysisResult): string | undefined => {
  const byId = new Map(analysis.sessions.map((s) => [s.id, s]));
  let cur = byId.get(sessionId);
  for (let i = 0; cur && i < 20; i++) {
    if (!cur.parentId) return cur.id;
    cur = byId.get(cur.parentId);
  }
  return undefined;
};

/** Medians of per-key numbers over the sessions of a column (a missing key counts as 0). */
function medianByKey(maps: Array<Map<string, number>>): Record<string, number> {
  const keys = new Set(maps.flatMap((m) => [...m.keys()]));
  return Object.fromEntries([...keys].map((k) => [k, Math.round(median(maps.map((m) => m.get(k) ?? 0)))]));
}

export function compareSessions(analysis: AnalysisResult, sessions: Session[], inputs: CompareColumnInput[]): CompareResult {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const rootIds = analysis.sessions.filter((s) => s.role === 'root').map((s) => s.id);
  const known = new Set(rootIds);
  for (const c of inputs) for (const id of c.ids) if (!known.has(id)) throw new Error(`session ${id} is not part of the analysis`);
  if (inputs.length < 2) throw new Error('comparison needs at least two sessions or groups');
  const used = inputs.flatMap((c) => c.ids);
  if (new Set(used).size !== used.length) throw new Error('a session can belong to one column only');

  const findingsOf = new Map<string, Array<{ rule: string }>>();
  for (const f of analysis.findings) {
    const root = f.sessionId === '*' ? undefined : rootOfFinding(f.sessionId, analysis);
    if (root) findingsOf.set(root, [...(findingsOf.get(root) ?? []), f]);
  }
  const per = new Map(used.map((id) => [id, metricsOf(id, analysis, findingsOf.get(id)?.length ?? 0)]));
  const paths = new Map(used.map((id) => [id, byId.get(id) ? pathOf(byId.get(id)!, byId) : []]));

  const columns: CompareColumn[] = inputs.map((c) => {
    const ms = c.ids.map((id) => per.get(id)!);
    const med = (f: (m: Metrics) => number): number => Math.round(median(ms.map((m) => f(m.metrics))));
    const metrics: Metrics = { turns: med((m) => m.turns), toolCalls: med((m) => m.toolCalls), tokens: med((m) => m.tokens), freshTokens: med((m) => m.freshTokens), agentMs: med((m) => m.agentMs), wallMs: med((m) => m.wallMs), delegations: med((m) => m.delegations), findings: med((m) => m.findings) };
    const rules: Record<string, number> = {};
    for (const id of c.ids) for (const rule of new Set((findingsOf.get(id) ?? []).map((f) => f.rule))) rules[rule] = (rules[rule] ?? 0) + 1;
    const stepShare: Record<string, number> = {};
    for (const id of c.ids) for (const key of new Set(paths.get(id)!.map((s) => s.key))) stepShare[key] = (stepShare[key] ?? 0) + 1 / c.ids.length;
    const representative = [...c.ids].sort((x, y) => Math.abs(per.get(x)!.metrics.tokens - metrics.tokens) - Math.abs(per.get(y)!.metrics.tokens - metrics.tokens))[0]!;
    return { name: c.name, ids: c.ids, representative, metrics, rules, stageTokens: medianByKey(ms.map((m) => m.stage)), agentTokens: medianByKey(ms.map((m) => m.agent)), stepShare };
  });

  const sigs = used.map((id) => signatureOf(byId.get(id)!, byId));
  const matrix = sigs.map((a) => sigs.map((b) => Math.round(similarity(a, b).score * 100) / 100));
  const groups = clusterSignatures(sigs);

  const ref = columns[0]!;
  const pathDiffs = columns.slice(1).map((c) => {
    const a = paths.get(ref.representative)!;
    const b = paths.get(c.representative)!;
    const al = alignPaths(a, b);
    return { column: c.name, a: ref.representative, b: c.representative, ...al, truncated: a.length >= MAX_PATH_STEPS || b.length >= MAX_PATH_STEPS };
  });

  const deviations: PeerDeviation[] = [];
  for (const group of groups.filter((g) => g.length >= MIN_PEERS)) {
    for (const id of group) {
      const mine = new Set(paths.get(id)!.map((s) => s.key));
      const others = group.filter((o) => o !== id);
      const keys = new Set(others.flatMap((o) => paths.get(o)!.map((s) => s.key)));
      for (const key of keys) {
        if (mine.has(key)) continue;
        const presence = others.filter((o) => paths.get(o)!.some((s) => s.key === key)).length / others.length;
        if (presence >= PEER_PRESENCE) deviations.push({ sessionId: id, step: key, presence: Math.round(presence * 100) / 100, group });
      }
    }
  }
  const note = deviations.length === 0 && groups.every((g) => g.length < MIN_PEERS) ? `deviations from peers need at least ${MIN_PEERS} similar sessions` : undefined;
  return { columns, roots: used, matrix, pathDiffs, groups, deviations, ...(note ? { note } : {}) };
}
