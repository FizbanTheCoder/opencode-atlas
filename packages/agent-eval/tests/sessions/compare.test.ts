import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { alignPaths, clusterSignatures, compareSessions, pathOf, signatureOf, similarity, type PathStep } from '../../src/sessions/compare.js';
import { parseSession } from '../../src/sessions/parse.js';
import { compareStored, formatComparison, resolveColumns, suggestGroups } from '../../src/sessions/service.js';
import { projectKey, putSession, setTags } from '../../src/sessions/store.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const steps = (...keys: string[]): PathStep[] => keys.map((key) => ({ key, count: 1 }));
const map = (...ss: Session[]) => new Map(ss.map((s) => [s.id, s]));

const ORDER = 'Create a test for the order flow with the cart and the payment for the mobile customer';

/** one run of the same task: delegates to analyzer then validator; `skill` adds a guard skill load, `tokens` sets the size */
function run(id: string, opts: { skill?: boolean; tokens?: number; prompt?: string; agent?: string; extra?: MsgSpec[] } = {}): Session[] {
  const root = session(id, [
    U(opts.prompt ?? ORDER),
    A('', { agent: opts.agent ?? 'orchestrator', tokens: { input: opts.tokens ?? 1000, output: 100 }, tools: [...(opts.skill ? [{ tool: 'skill', input: { name: 'guard' } }] : []), task('team/analyzer', 'a', 'ok', { child: `${id}_k1` }), task('team/validator', 'b', 'ok', { child: `${id}_k2` })] }),
    A('Done.', { agent: opts.agent ?? 'orchestrator', tokens: { input: 1200, output: 50 } }),
    ...(opts.extra ?? []),
  ], { agent: opts.agent ?? 'orchestrator' });
  const k1 = session(`${id}_k1`, [U('a'), A('ok', { agent: 'team/analyzer', tokens: { input: 3000, output: 200 } })], { agent: 'team/analyzer' });
  const k2 = session(`${id}_k2`, [U('b'), A('ok', { agent: 'team/validator', tokens: { input: 2000, output: 100 } })], { agent: 'team/validator' });
  return [root, k1, k2];
}

describe('paths', () => {
  it('pathOf lists agents, delegations (subagent session inlined), skills and tools in order and collapses repeats', () => {
    const [root, k1, k2] = run('ses_p', { skill: true });
    const p = pathOf(root!, map(root!, k1!, k2!));
    expect(p.map((s) => s.key)).toEqual(['agent:orchestrator', 'skill:guard', 'task→team/analyzer', 'agent:team/analyzer', 'task→team/validator', 'agent:team/validator']);
    const loop = session('ses_loop', [U('x'), A('', { tools: [{ tool: 'bash', input: { command: 'a' } }, { tool: 'bash', input: { command: 'b' } }, { tool: 'read', input: {} }] })]);
    expect(pathOf(loop, map(loop)).map((s) => [s.key, s.count])).toEqual([['agent:orchestrator', 1], ['bash', 2], ['read', 1]]);
  });

  it('alignPaths finds the first step where two runs part, and the shared share', () => {
    const r = alignPaths(steps('a', 'b', 'skill:x', 'c'), steps('a', 'b', 'c', 'd'));
    expect(r.ops.map((o) => `${o.op === 'same' ? '=' : o.op === 'onlyA' ? '-' : '+'}${o.key}`)).toEqual(['=a', '=b', '-skill:x', '=c', '+d']);
    expect(r.divergenceAt).toBe(2);
    expect(r.sameShare).toBeCloseTo(0.75, 5);
    expect(alignPaths(steps('a'), steps('a')).divergenceAt).toBeUndefined();
    expect(alignPaths([], []).sameShare).toBe(1);
  });
});

describe('similarity and clusters', () => {
  it('same task scores high even with different root agents; an unrelated task scores low; groups are formed', () => {
    const a = run('ses_a');
    const b = run('ses_b', { agent: 'orchestrator-v2' });
    const c = run('ses_c', { prompt: 'Explain how the payment retry scheduler decides on the backoff interval', agent: 'other' });
    const sig = (r: Session[]) => signatureOf(r[0]!, map(...r));
    const same = similarity(sig(a), sig(b));
    expect(same.score).toBeGreaterThan(0.6);
    expect(same.reasons.join(' ')).toContain('different root agents');
    expect(similarity(sig(a), sig(c)).score).toBeLessThan(0.6);
    const groups = clusterSignatures([sig(a), sig(b), sig(c)]);
    expect(groups.find((g) => g.includes('ses_a'))).toEqual(expect.arrayContaining(['ses_a', 'ses_b']));
    expect(groups.find((g) => g.includes('ses_c'))).toEqual(['ses_c']);
  });
});

describe('compareSessions', () => {
  const all = [...run('ses_x1', { tokens: 1000 }), ...run('ses_x2', { tokens: 9000, skill: true })];
  const analysis = analyzeSessions(all);

  it('compares two runs: metrics with children rolled up, the path divergence, findings per rule', () => {
    const r = compareSessions(analysis, all, [{ name: 'run 1', ids: ['ses_x1'] }, { name: 'run 2', ids: ['ses_x2'] }]);
    expect(r.columns.map((c) => c.metrics.tokens)).toEqual([1100 + 1250 + 3200 + 2100, 9100 + 1250 + 3200 + 2100]);
    expect(r.columns[0]!.metrics.delegations).toBe(2);
    expect(r.columns[1]!.stepShare['skill:guard']).toBe(1);
    expect(r.columns[0]!.stepShare['skill:guard']).toBeUndefined();
    const d = r.pathDiffs[0]!;
    expect(d).toMatchObject({ column: 'run 2', a: 'ses_x1', b: 'ses_x2', divergenceAt: 1 });
    expect(d.ops[1]).toEqual({ op: 'onlyB', key: 'skill:guard', b: 1 });
    expect(r.matrix).toHaveLength(2);
    expect(r.matrix[0]![0]).toBe(1);
    expect(r.groups).toHaveLength(1);
    expect(r.columns[1]!.agentTokens['team/analyzer']).toBe(3200);
  });

  it('a column of several sessions is summarised by medians, step shares and a representative', () => {
    const more = [...all, ...run('ses_x3', { tokens: 5000 }), ...run('ses_x4', { tokens: 5200, skill: true })];
    const a = analyzeSessions(more);
    const r = compareSessions(a, more, [{ name: 'A', ids: ['ses_x1', 'ses_x3'] }, { name: 'B', ids: ['ses_x2', 'ses_x4'] }]);
    expect(r.columns[1]!.metrics.tokens).toBe(Math.round((9100 + 1250 + 3200 + 2100 + 5300 + 1250 + 3200 + 2100) / 2));
    expect(r.columns[0]!.representative).toMatch(/ses_x[13]/);
    expect(r.columns[1]!.stepShare['skill:guard']).toBe(1);
    expect(r.columns[0]!.stepShare['skill:guard']).toBeUndefined(); // none of A has it: an absent key means 0
  });

  it('rejects one column, sessions that were not analysed and a session in two columns', () => {
    expect(() => compareSessions(analysis, all, [{ name: 'a', ids: ['ses_x1'] }])).toThrow(/at least two/);
    expect(() => compareSessions(analysis, all, [{ name: 'a', ids: ['ses_x1'] }, { name: 'b', ids: ['ses_nope'] }])).toThrow(/not part of the analysis/);
    expect(() => compareSessions(analysis, all, [{ name: 'a', ids: ['ses_x1'] }, { name: 'b', ids: ['ses_x1'] }])).toThrow(/one column only/);
  });

  it('deviations from peers need four similar sessions: the one that skipped a step the others take is reported', () => {
    const peers = [...run('ses_d1', { skill: true }), ...run('ses_d2', { skill: true }), ...run('ses_d3', { skill: true }), ...run('ses_d4')];
    const a = analyzeSessions(peers);
    const r = compareSessions(a, peers, ['ses_d1', 'ses_d2', 'ses_d3', 'ses_d4'].map((id) => ({ name: id, ids: [id] })));
    expect(r.deviations).toEqual([expect.objectContaining({ sessionId: 'ses_d4', step: 'skill:guard', presence: 1 })]);
    const three = compareSessions(analyzeSessions(peers.slice(0, 9)), peers.slice(0, 9), ['ses_d1', 'ses_d2', 'ses_d3'].map((id) => ({ name: id, ids: [id] })));
    expect(three.deviations).toEqual([]);
    expect(three.note).toMatch(/at least 4/);
  });
});

describe('stored comparison', () => {
  let dir: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-cmp-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('compares tag groups (before / after), names columns after the session or the tag, suggests groups of similar sessions and prints a table', async () => {
    for (const [id, tag, tokens, skill] of [['ses_b1', 'before', 9000, false], ['ses_b2', 'before', 9500, false], ['ses_a1', 'after', 3000, true], ['ses_a2', 'after', 3200, true]] as const) {
      for (const s of run(id, { tokens, skill })) putSession(dir, key, s);
      setTags(dir, key, id, [tag]);
    }
    putSession(dir, key, session('ses_other', [U('Explain how the payment retry scheduler decides on the backoff interval'), A('Because.')]));
    expect(resolveColumns(dir, key, { tags: ['before', 'after'] }).map((c) => [c.name, c.ids.length])).toEqual([['#before', 2], ['#after', 2]]);
    expect(() => resolveColumns(dir, key, { tags: ['nope'] })).toThrow(/no session carries the tag/);
    const { comparison } = await compareStored(dir, key, { tags: ['before', 'after'] });
    expect(comparison.columns.map((c) => c.name)).toEqual(['#before', '#after']);
    expect(comparison.columns[0]!.metrics.tokens).toBeGreaterThan(comparison.columns[1]!.metrics.tokens);
    expect(comparison.columns[1]!.stepShare['skill:guard']).toBe(1);
    const text = formatComparison(comparison);
    expect(text).toContain('#before');
    expect(text).toMatch(/tokens\s+\d+k?/);
    expect(text).toContain('only in #after: skill:guard');
    const groups = suggestGroups(dir, key);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ids.sort()).toEqual(['ses_a1', 'ses_a2', 'ses_b1', 'ses_b2']);
    await expect(compareStored(dir, key, { ids: ['ses_a1'] })).rejects.toThrow(/at least two/);
    expect(resolveColumns(dir, key, { ids: ['ses_a1', 'ses_b1'] }).map((c) => c.name)).toEqual(['Session ses_a1', 'Session ses_b1']);
  });
});
