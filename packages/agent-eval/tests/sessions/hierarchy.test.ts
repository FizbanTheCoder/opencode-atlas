import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { compareSessions, pathOf } from '../../src/sessions/compare.js';
import { MAX_SESSIONS_PER_ANALYSIS } from '../../src/sessions/model.js';
import { parseSession } from '../../src/sessions/parse.js';
import { analyzeStored, autoLinkSubagents } from '../../src/sessions/service.js';
import { getSession, listSessions, loadWithDescendants, projectKey, putSession } from '../../src/sessions/store.js';
import type { Session } from '../../src/sessions/model.js';
import { T0, jsonExport, task, type MsgSpec } from './builders.js';
import { miniGraph } from './graph-builder.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

/** orchestrator (root, stage PLAN) → team/analyzer (child) → team/validator (grandchild, hits a failing script) */
function threeLevels(): Session[] {
  const root = session('ses_top', [
    U('Create a test for the order flow'),
    A('STATE phase: PLAN', { agent: 'orchestrator', tokens: { input: 1000, output: 100 } }),
    A('', { agent: 'orchestrator', tokens: { input: 1100, output: 50 }, durationMs: 9000, tools: [task('team/analyzer', 'analyse', 'done', { child: 'ses_mid', durationMs: 8000 })] }),
    A('All set.', { agent: 'orchestrator', tokens: { input: 1200, output: 60 } }),
  ]);
  const mid = session('ses_mid', [
    U('analyse'),
    A('', { agent: 'team/analyzer', tokens: { input: 3000, output: 300 }, durationMs: 6000, tools: [task('team/validator', 'validate', 'ok', { child: 'ses_leaf', durationMs: 4000 })] }),
    A('analysis done', { agent: 'team/analyzer', tokens: { input: 3200, output: 100 } }),
  ], { agent: 'team/analyzer' });
  const leaf = session('ses_leaf', [
    U('validate'),
    A('', { agent: 'team/validator', tokens: { input: 2000, output: 100 }, tools: [{ tool: 'bash', input: { command: 'node check.js' }, output: 'Error: spec invalid', status: 'error' }] }),
    A('invalid', { agent: 'team/validator', tokens: { input: 2100, output: 40 } }),
  ], { agent: 'team/validator' });
  return [root, mid, leaf];
}

describe('three-level hierarchy', () => {
  const all = threeLevels();
  const r = analyzeSessions(all, { graph: miniGraph() });

  it('knows each session depth and parent; the roll-ups of every level include everything below', () => {
    expect(r.rootCount).toBe(1);
    expect(r.sessions.map((s) => [s.id, s.depth, s.parentId])).toEqual([['ses_top', 0, undefined], ['ses_mid', 1, 'ses_top'], ['ses_leaf', 2, 'ses_mid']]);
    const sum = (s: Session) => s.totals.tokens.input + s.totals.tokens.output;
    expect(r.sessions[0]!.withChildren).toMatchObject({ sessions: 3 });
    expect(r.sessions[1]!.withChildren).toMatchObject({ sessions: 2 });
    expect(r.sessions[2]!.withChildren).toMatchObject({ sessions: 1 });
    const t = r.sessions[0]!.withChildren.tokens;
    expect(t.input + t.output).toBe(all.reduce((n, s) => n + sum(s), 0));
    const m = r.sessions[1]!.withChildren.tokens;
    expect(m.input + m.output).toBe(sum(all[1]!) + sum(all[2]!));
  });

  it('a grandchild inherits the stage in force when its ancestor chain delegated; findings are anchored there', () => {
    const leaf = r.sessions.find((s) => s.id === 'ses_leaf')!;
    expect(leaf.timeline.filter((e) => e.kind !== 'user').every((e) => e.stage === 'PLAN')).toBe(true);
    expect(r.findings.find((f) => f.rule === 'tool-error')).toMatchObject({ sessionId: 'ses_leaf', stage: 'PLAN', agent: 'team/validator' });
    expect(r.aggregate.stages.find((s) => s.stage === 'PLAN')!.turns).toBeGreaterThanOrEqual(6);
  });

  it('delegations at both levels, measured with the real size of the subagent subtree session', () => {
    const d = (from: string, to: string) => r.aggregate.delegations.find((x) => x.from === from && x.to === to)!;
    expect(d('orchestrator', 'team/analyzer')).toMatchObject({ count: 1, measured: 1, tokens: 3300 + 3300 });
    expect(d('team/analyzer', 'team/validator')).toMatchObject({ count: 1, measured: 1, tokens: 2100 + 2140 });
    expect(r.aggregate.coverage).toEqual({ childrenReferenced: 2, childrenLoaded: 2 });
  });

  it('the execution path walks down all three levels in order', () => {
    expect(pathOf(all[0]!, new Map(all.map((s) => [s.id, s]))).map((s) => s.key)).toEqual(['stage:PLAN', 'agent:orchestrator', 'task→team/analyzer', 'agent:team/analyzer', 'task→team/validator', 'agent:team/validator', 'bash']);
  });

  it('a comparison counts the whole tree of each column', () => {
    const other = threeLevels().map((s) => ({ ...s, id: s.id.replace('ses_', 'ses_b_'), children: s.children.map((c) => c.replace('ses_', 'ses_b_')), turns: s.turns.map((t) => ({ ...t, toolCalls: t.toolCalls.map((c) => ({ ...c, childSessionId: c.childSessionId?.replace('ses_', 'ses_b_') })) })) }));
    const both = [...all, ...other];
    const a = analyzeSessions(both);
    const c = compareSessions(a, both, [{ name: 'A', ids: ['ses_top'] }, { name: 'B', ids: ['ses_b_top'] }]);
    expect(c.columns[0]!.metrics.delegations).toBe(2);
    expect(c.columns[0]!.metrics.turns).toBe(all.reduce((n, s) => n + s.turns.length, 0));
    expect(c.columns[0]!.metrics.tokens).toBe(c.columns[1]!.metrics.tokens);
    expect(c.pathDiffs[0]!.divergenceAt).toBeUndefined();
  });
});

describe('the limit counts main sessions only', () => {
  it('a main session with 22 subagent sessions is one root; 23 loose sessions are 23 roots — and that is allowed up to the limit', () => {
    expect(MAX_SESSIONS_PER_ANALYSIS).toBeGreaterThanOrEqual(25);
    const kids = Array.from({ length: 22 }, (_, i) => session(`ses_k${i}`, [U('x'), A('ok', { agent: 'team/analyzer' })], { agent: 'team/analyzer' }));
    const root = session('ses_root', [U('go'), A('', { agent: 'orchestrator', tools: kids.map((k) => task('team/analyzer', `p-${k.id}`, 'ok', { child: k.id })) }), A('Done.', { agent: 'orchestrator' })]);
    const linked = analyzeSessions([root, ...kids]);
    expect(linked.rootCount).toBe(1);
    expect(linked.sessions).toHaveLength(23);
    expect(analyzeSessions([...kids, session('ses_loose', [U('y'), A('z')])]).rootCount).toBe(23);
  });
});

describe('autoLinkSubagents', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-autolink-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bareTask = (subagent: string, prompt: string, extra: Record<string, unknown> = {}) => ({ tool: 'task', input: { description: `call ${subagent}`, subagent_type: subagent, prompt }, output: 'result', ...extra });
  const sub = (id: string, agent: string, createdOffset?: number, messages: MsgSpec[] = [U('x'), A('ok', { agent })]): Session =>
    session(id, messages, { title: `Work on it (@${agent} subagent)`, agent, ...(createdOffset !== undefined ? { time: { created: T0 + createdOffset, updated: T0 + createdOffset + 3000 } } : {}) });

  it('links loose subagent sessions to the delegation that started them, across three levels, and binds the task call', () => {
    // top delegates (call at +100..+300) to analyzer; the analyzer session (created at +150) delegates to validator
    const top = session('ses_top', [U('go'), A('', { agent: 'orchestrator', tools: [bareTask('team/analyzer', 'a')] })]);
    const mid = sub('ses_mid', 'team/analyzer', 150, [U('x'), A('', { agent: 'team/analyzer', offsetMs: 150, tools: [bareTask('team/validator', 'v')] })]);
    const leaf = sub('ses_leaf', 'team/validator', 400);
    for (const s of [leaf, top, mid]) putSession(dir, key, s);
    expect(listSessions(dir, key).filter((h) => h.root)).toHaveLength(3);
    const res = autoLinkSubagents(dir, key);
    expect(res.linked.map((l) => `${l.child}->${l.parent}`).sort()).toEqual(['ses_leaf->ses_mid', 'ses_mid->ses_top']);
    expect(res.ambiguous).toEqual([]);
    expect(listSessions(dir, key).filter((h) => h.root).map((h) => h.id)).toEqual(['ses_top']);
    expect(loadWithDescendants(dir, key, ['ses_top']).map((s) => s.id).sort()).toEqual(['ses_leaf', 'ses_mid', 'ses_top']);
    expect(getSession(dir, key, 'ses_top')!.turns[1]!.toolCalls[0]!.childSessionId).toBe('ses_mid'); // the call is bound: stage and delegation costs resolve
    expect(autoLinkSubagents(dir, key)).toEqual({ linked: [], ambiguous: [], unmatched: [] }); // idempotent
  });

  it('parallel delegations to the same agent are told apart by time; a session with no matching delegation is reported as unmatched', async () => {
    const top = session('ses_p', [U('go'), A('', { agent: 'orchestrator', tools: [bareTask('team/analyzer', 'first', { startOffset: 100, durationMs: 500 }), bareTask('team/analyzer', 'second', { startOffset: 5000, durationMs: 500 })] })]);
    const first = sub('ses_a1', 'team/analyzer', 200);
    const second = sub('ses_a2', 'team/analyzer', 5200);
    for (const s of [top, first, second]) putSession(dir, key, s);
    const res = autoLinkSubagents(dir, key);
    expect(res.linked.map((l) => `${l.child}->${l.parent}`).sort()).toEqual(['ses_a1->ses_p', 'ses_a2->ses_p']);
    expect(getSession(dir, key, 'ses_p')!.turns[1]!.toolCalls.map((c) => c.childSessionId)).toEqual(['ses_a1', 'ses_a2']);
    const analysis = await analyzeStored(dir, key, { ids: ['ses_p'] });
    expect(analysis.analysis.rootCount).toBe(1);
    expect(analysis.analysis.sessions).toHaveLength(3);

    const noTimes = session('ses_q', [U('go'), A('', { agent: 'orchestrator', tools: [bareTask('team/writer', 'a'), bareTask('team/writer', 'b')] })]);
    const orphan = session('ses_w', [U('x'), A('ok')], { title: 'Write (@team/writer subagent)', agent: 'team/writer' });
    const stray = sub('ses_s', 'team/other', 100);
    for (const s of [noTimes, orphan, stray]) putSession(dir, key, s);
    // orphan has the default (identical) timestamps; both calls are inside the window → the earlier call wins by time, so it links; the stray has no delegation
    const res2 = autoLinkSubagents(dir, key);
    expect(res2.unmatched).toEqual(['ses_s']);
    expect(res2.linked.map((l) => l.child)).toEqual(['ses_w']);
  });
});
