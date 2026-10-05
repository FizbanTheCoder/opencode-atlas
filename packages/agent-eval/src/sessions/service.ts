import { buildGraph, loadConfig, type AtlasGraph } from 'opencode-atlas';
import { analyzeSessions, type AnalysisResult } from './analyze.js';
import { MAX_SESSIONS_PER_ANALYSIS, totalTokens, type Session } from './model.js';
import { parseSession } from './parse.js';
import { sanitizeThresholds, type Finding, type SessionThresholds } from './findings.js';
import { getSession, listSessions, loadWithDescendants, putSession } from './store.js';
import { loadTriage } from './triage.js';

/**
 * Shared by the CLI and the dashboard API (S24): everything that is more than a pure function of sessions but still not UI.
 */

/** Atlas graph of a project (with its external atlas config when given); `undefined` + a reason when it cannot be built. */
export async function loadProjectGraph(project: string, atlasConfig?: string): Promise<{ graph?: AtlasGraph; warning?: string }> {
  try {
    return { graph: await buildGraph(project, await loadConfig(project, atlasConfig)) };
  } catch (err) {
    return { warning: `structure links unavailable — the project graph could not be built: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Parses text (JSON or markdown export) and stores it; returns the stored session. */
export function importText(dir: string, key: string, text: string, label?: string): { session: Session; replaced: boolean } {
  const parsed = parseSession(text);
  const session = label?.trim() ? { ...parsed, label: label.trim().slice(0, 120) } : parsed;
  const { replaced } = putSession(dir, key, session);
  return { session, replaced };
}

/** The root sessions an analysis should use: the given ids (must be stored), else the newest roots up to the limit. */
export function chooseRoots(dir: string, key: string, ids?: string[], limit = MAX_SESSIONS_PER_ANALYSIS): string[] {
  if (ids && ids.length > 0) {
    const missing = ids.filter((id) => !getSession(dir, key, id));
    if (missing.length) throw new Error(`session(s) not found in the store: ${missing.join(', ')}`);
    if (ids.length > MAX_SESSIONS_PER_ANALYSIS) throw new Error(`at most ${MAX_SESSIONS_PER_ANALYSIS} sessions can be analysed together (got ${ids.length})`);
    return ids;
  }
  return listSessions(dir, key).filter((h) => h.root && !h.unreadable).slice(0, limit).map((h) => h.id);
}

export async function analyzeStored(dir: string, key: string, opts: { ids?: string[]; project?: string; atlasConfig?: string; graph?: AtlasGraph; thresholds?: unknown } = {}): Promise<{ analysis: AnalysisResult; sessions: Session[]; warning?: string }> {
  const roots = chooseRoots(dir, key, opts.ids);
  if (roots.length === 0) throw new Error('no sessions to analyse — import some first');
  const sessions = loadWithDescendants(dir, key, roots);
  let graph = opts.graph;
  let warning: string | undefined;
  if (!graph && opts.project) {
    const loaded = await loadProjectGraph(opts.project, opts.atlasConfig);
    graph = loaded.graph;
    warning = loaded.warning;
  }
  const { thresholds, ignored } = sanitizeThresholds(opts.thresholds);
  const notes = [warning, ignored.length ? `ignored threshold settings: ${ignored.join(', ')}` : undefined].filter(Boolean).join('; ');
  const analysis = analyzeSessions(sessions, { ...(graph ? { graph } : {}), thresholds, triage: loadTriage(dir, key) });
  return { analysis, sessions, ...(notes ? { warning: notes } : {}) };
}

// ---------- text rendering (CLI) ----------

const fmtMs = (ms: number): string => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
const fmtTok = (n: number): string => (n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : String(n));

export function formatAnalysis(a: AnalysisResult, format: 'table' | 'md' = 'table'): string {
  const md = format === 'md';
  const h = (t: string): string => (md ? `\n## ${t}\n` : `\n${t.toUpperCase()}`);
  const L: string[] = [];
  const tilde = a.aggregate.totals.tokensEstimated ? '~' : '';
  L.push(md ? `# Session analysis — ${a.rootCount} session(s)` : `Session analysis — ${a.rootCount} session(s), ${a.findings.length} finding(s)`);
  L.push(`${tilde}${fmtTok(totalTokens(a.aggregate.totals.tokens))} tokens (fresh ${fmtTok(a.aggregate.totals.tokens.input + a.aggregate.totals.tokens.output + a.aggregate.totals.tokens.reasoning)}, cache read ${fmtTok(a.aggregate.totals.tokens.cacheRead)}), agents worked ${fmtMs(a.aggregate.totals.agentMs)} of ${fmtMs(a.aggregate.totals.durationMs)} wall-clock${a.aggregate.totals.tokensEstimated ? '   (~ = estimated from text length: markdown exports carry no token counts)' : ''}${a.graphAvailable ? '' : '   [no project graph: structure rules are off]'}`);
  L.push(h('Sessions'));
  for (const s of a.sessions.filter((x) => x.role === 'root')) {
    L.push(`${md ? '- ' : '  '}${s.id}  ${s.label ? `${s.label} — ` : ""}${s.title}  [${s.agent ?? '?'}]  ${s.totals.turns} turns, ${s.totals.toolCalls} tool calls, ${fmtMs(s.totals.durationMs)}, ${s.source === 'opencode-markdown' ? '~' : ''}${fmtTok(totalTokens(s.withChildren.tokens))} tok, children ${s.children.filter((c) => c.loaded).length}/${s.children.length}`);
  }
  if (a.aggregate.rules.length) {
    L.push(h('Problems by rule'));
    for (const r of a.aggregate.rules) L.push(`${md ? '- ' : '  '}[${r.severity}] ${r.rule} — ${r.count}× in ${r.sessions} session(s)${r.impactTokens ? `, ~${fmtTok(r.impactTokens)} tokens` : ''}${r.impactMs ? `, ~${fmtMs(r.impactMs)}` : ''}`);
  }
  if (a.suppressed > 0) L.push('', `${a.suppressed} finding(s) hidden: those kinds were dismissed as false alarms (agent-eval sessions triage list).`);
  if (a.findings.length) {
    L.push(h('Findings'));
    for (const f of a.findings) {
      L.push(`${md ? '- ' : '  '}[${f.severity}${f.triage ? ', known' : ''}] ${f.rule}  ${f.sessionId === '*' ? '' : `${f.sessionId}${f.turnIndex !== undefined ? `#${f.turnIndex}` : ''}`}${f.stage ? `  stage ${f.stage}` : ''}${f.agent ? `  agent ${f.agent}` : ''}${f.tool ? `  ${f.tool}` : ''}`);
      L.push(`${md ? '  ' : '      '}${f.title} — ${f.detail}`);
      if (f.evidence) L.push(`${md ? '  ' : '      '}evidence: ${f.evidence}`);
      if (f.impact) L.push(`${md ? '  ' : '      '}impact${f.impact.estimated ? ' (estimated)' : ''}: ${[f.impact.tokens ? `~${fmtTok(f.impact.tokens)} tokens` : '', f.impact.ms ? `~${fmtMs(f.impact.ms)}` : ''].filter(Boolean).join(', ')}`);
      L.push(`${md ? '  ' : '      '}→ ${f.recommendation}`);
    }
  }
  L.push(h('Agents'));
  for (const g of a.aggregate.agents) L.push(`${md ? '- ' : '  '}${g.agent}  ${g.turns} turns, self ${fmtMs(g.selfMs)}, ${tilde}${fmtTok(totalTokens(g.tokens))} tok, ${g.findings} finding(s)${g.nodeId ? '' : a.graphAvailable ? '  (not in graph)' : ''}`);
  if (a.aggregate.delegations.length) {
    L.push(h('Delegations'));
    for (const d of a.aggregate.delegations) L.push(`${md ? '- ' : '  '}${d.from} → ${d.to}  ${d.count}×${d.failed ? `, ${d.failed} failed` : ''}, avg ${fmtMs(d.avgMs)}${d.measured ? `, ${fmtTok(d.tokens)} tok (measured on ${d.measured} imported session(s))` : ''}${d.unknown ? '  UNKNOWN AGENT' : d.declared === false ? '  NOT DECLARED' : ''}`);
  }
  if (a.aggregate.stages.length > 1 || a.aggregate.stages[0]?.stage !== '(no stage)') {
    L.push(h('Stages'));
    for (const s of a.aggregate.stages) L.push(`${md ? '- ' : '  '}${s.stage}  ${s.turns} turns, ${fmtMs(s.ms)}, ${tilde}${fmtTok(totalTokens(s.tokens))} tok`);
  }
  if (a.aggregate.outliers.length) {
    L.push(h('Outliers'));
    for (const o of a.aggregate.outliers) L.push(`${md ? '- ' : '  '}${o}`);
  }
  if (a.aggregate.coverage.childrenReferenced > a.aggregate.coverage.childrenLoaded) {
    L.push('', `${a.aggregate.coverage.childrenReferenced - a.aggregate.coverage.childrenLoaded} of ${a.aggregate.coverage.childrenReferenced} subagent session(s) are not imported — their tokens/costs are not in the numbers above (import with --id to include them).`);
  }
  return L.join('\n') + '\n';
}
