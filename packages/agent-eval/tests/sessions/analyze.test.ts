import { describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { MAX_SESSIONS_PER_ANALYSIS } from '../../src/sessions/model.js';
import { parseSession } from '../../src/sessions/parse.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';
import { miniGraph } from './graph-builder.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

// a root session whose delegation to team/analyzer has an imported child session
const root = () =>
  session('ses_root', [
    U('start'),
    A('', { tools: [task('team/analyzer', 'Return JSON only. analyse', '{"ok":true}', { child: 'ses_kid', durationMs: 6000 })], durationMs: 10_000, tokens: { input: 1000, output: 100 }, cost: 0.01 }),
    A('STATE phase: CHECKPOINT_A\n\n{"status":"completed","a":1,"b":2}', { durationMs: 2000, tokens: { input: 1200, output: 80 }, cost: 0.01 }),
    U('?'),
    A('Done: the analysis is ready.', { durationMs: 1000, cost: 0.002 }),
  ]);
const kid = () => session('ses_kid', [U('analyse'), A('{"ok":true}', { agent: 'team/analyzer', durationMs: 5500, tokens: { input: 4000, output: 300 }, cost: 0.05 })], { agent: 'team/analyzer' });

describe('analyzeSessions', () => {
  it('builds per-session reports with children rolled up, per-agent self time, stages, tools and delegations with real child cost', () => {
    const r = analyzeSessions([root(), kid()], { graph: miniGraph() });
    expect(r.rootCount).toBe(1);
    expect(r.sessions.map((s) => [s.id, s.role, s.parentId])).toEqual([['ses_root', 'root', undefined], ['ses_kid', 'child', 'ses_root']]);
    const rootReport = r.sessions[0]!;
    expect(rootReport.children).toEqual([{ id: 'ses_kid', loaded: true, subagent: 'team/analyzer' }]);
    expect(rootReport.withChildren.sessions).toBe(2);
    expect(rootReport.withChildren.cost).toBeCloseTo(0.01 + 0.01 + 0.002 + 0.05, 5);
    const orch = r.aggregate.agents.find((a) => a.agent === 'orchestrator')!;
    expect(orch).toMatchObject({ nodeId: 'agent:orchestrator', turns: 3 });
    expect(orch.selfMs).toBe(10_000 - 6000 + 2000 + 1000); // time spent waiting for a delegation is not the orchestrator's own
    expect(r.aggregate.agents.find((a) => a.agent === 'team/analyzer')).toMatchObject({ turns: 1, nodeId: 'agent:team/analyzer' });
    const d = r.aggregate.delegations[0]!;
    expect(d).toMatchObject({ from: 'orchestrator', to: 'team/analyzer', count: 1, failed: 0, totalMs: 6000, measured: 1, declared: true });
    expect(d.tokens).toBe(4300); // the real size of the child session, not an estimate
    expect(r.aggregate.stages.map((s) => s.stage)).toEqual(['(no stage)', 'CHECKPOINT_A']);
    expect(r.aggregate.tools.map((t) => [t.tool, t.calls, t.errors, t.totalMs])).toEqual([['task', 1, 0, 6000]]);
    expect(r.aggregate.coverage).toEqual({ childrenReferenced: 1, childrenLoaded: 1 });
    expect(r.graphAvailable).toBe(true);
  });

  it('findings are anchored on the timeline (turn + call), carry stage and agent, and the user “?” links to the JSON reply', () => {
    const r = analyzeSessions([root(), kid()], { graph: miniGraph() });
    const json = r.findings.find((f) => f.rule === 'final-reply-json')!;
    const conf = r.findings.find((f) => f.rule === 'user-confusion')!;
    expect(json).toBeDefined();
    expect(conf).toBeDefined();
    const timeline = r.sessions[0]!.timeline;
    const jsonEvent = timeline.find((e) => e.turnIndex === json.turnIndex && e.kind === 'assistant')!;
    expect(jsonEvent.findingIds).toContain(json.id);
    expect(jsonEvent.findingIds).toContain(conf.id); // related turn
    expect(timeline.find((e) => e.turnIndex === conf.turnIndex && e.kind === 'user')!.findingIds).toContain(conf.id);
    expect(json).toMatchObject({ stage: 'CHECKPOINT_A', agent: 'orchestrator' });
    const toolEvent = timeline.find((e) => e.kind === 'tool')!;
    expect(toolEvent).toMatchObject({ label: '→ team/analyzer', childSessionId: 'ses_kid', durationMs: 6000, subagent: 'team/analyzer' });
    expect(toolEvent.startMs).toBeGreaterThanOrEqual(0);
    expect(r.aggregate.rules.find((x) => x.rule === 'final-reply-json')).toMatchObject({ sessions: 1, severity: 'warning' });
  });

  it('across sessions: rule recurrence counts distinct root sessions; declared-but-unused skills/delegations need the graph and agents that ran', () => {
    const second = session('ses_two', [U('again'), A('{"status":"completed","x":1,"y":2}', { agent: 'orchestrator' })]);
    const r = analyzeSessions([root(), kid(), second], { graph: miniGraph() });
    expect(r.rootCount).toBe(2);
    expect(r.aggregate.rules.find((x) => x.rule === 'final-reply-json')).toMatchObject({ count: 2, sessions: 2 });
    const titles = r.findings.filter((f) => f.id.includes(':*:')).map((f) => `${f.rule}|${f.title}`).sort();
    expect(titles).toEqual(['declared-delegation-unused|orchestrator never delegated to team/validator', 'skill-never-loaded|orchestrator never loaded guard']);
    // without the graph those structure findings do not exist, and nothing else breaks
    const noGraph = analyzeSessions([root(), kid(), second]);
    expect(noGraph.graphAvailable).toBe(false);
    expect(noGraph.findings.filter((f) => f.category === 'structure')).toEqual([]);
    // a loaded skill and a made delegation silence the findings
    const used = session('ses_load', [U('x'), A('', { agent: 'orchestrator', tools: [{ tool: 'skill', input: { name: 'guard' } }, task('team/validator', 'p', 'ok'), task('team/analyzer', 'p2', 'ok')] }), A('done')]);
    expect(analyzeSessions([used], { graph: miniGraph() }).findings.filter((f) => f.id.includes(':*:')).map((f) => f.title)).toEqual([]);
  });

  it('flags outliers against the median when there are at least three roots, and refuses more than ten roots', () => {
    const cheap = (n: number) => session(`ses_c${n}`, [U('x'), A('ok', { cost: 0.01, durationMs: 1000 })]);
    const costly = session('ses_big', [U('x'), A('ok', { cost: 0.5, durationMs: 90_000 })]);
    expect(analyzeSessions([cheap(1), cheap(2), costly]).aggregate.outliers.some((o) => o.includes('cost'))).toBe(true);
    expect(() => analyzeSessions(Array.from({ length: MAX_SESSIONS_PER_ANALYSIS + 1 }, (_, i) => cheap(i)))).toThrow(/at most 10 sessions/);
    expect(analyzeSessions(Array.from({ length: MAX_SESSIONS_PER_ANALYSIS }, (_, i) => cheap(i))).rootCount).toBe(10);
  });

  it('markdown sessions are analysed too, with estimated tokens flagged in the totals', () => {
    const md = parseSession('# T\n\n**Session ID:** ses_md\n\n---\n\n## User\n\nhi\n\n---\n\n## Assistant (Agent · Model · 2.0s)\n\n{"status":"completed","a":1,"b":2}\n');
    const r = analyzeSessions([md]);
    expect(r.aggregate.totals.tokensEstimated).toBe(true);
    expect(r.findings.map((f) => f.rule)).toContain('final-reply-json');
  });
});
