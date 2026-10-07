import { describe, expect, it } from 'vitest';
import { delegationsOf, startContext, subtreeTokens, turnGaps } from '../../src/sessions/delegations.js';
import { buildExpectLookup, sanitizeExpect } from '../../src/sessions/expect.js';
import { DEFAULT_THRESHOLDS, RULE_BY_ID } from '../../src/sessions/findings.js';
import type { Session } from '../../src/sessions/model.js';
import { parseSession } from '../../src/sessions/parse.js';
import { runRules } from '../../src/sessions/rules.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (messages: MsgSpec[], id = 'ses_flow'): Session => parseSession(JSON.stringify(jsonExport(id, messages)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const call = (to: string, prompt: string, extra: Parameters<typeof task>[3] = {}, output = 'ok'): MsgSpec => A('', { agent: 'boss', tools: [task(to, prompt, output, extra)] });
const only = (s: Session, rule: string, opts: { root?: boolean; loaded?: ReadonlyMap<string, Session>; expect?: ReturnType<typeof buildExpectLookup> } = {}) =>
  runRules(s, opts.loaded ?? new Map(), undefined, DEFAULT_THRESHOLDS, opts.root ?? true, opts.expect).filter((f) => f.rule === rule);

describe('delegation ledger', () => {
  it('lists every task call with caller, callee, request window, duration and result; subtree tokens follow the imported children', () => {
    const child = session([U('x'), A('done', { tokens: { input: 1000, output: 10, cacheRead: 4000 } })], 'ses_kid');
    const parent = session([U('go'), call('team/a', 'first', { child: 'ses_kid', durationMs: 7000 }, 'result text'), U('again'), call('team/b', 'second')], 'ses_parent');
    const ds = delegationsOf(parent, new Map([['ses_kid', child]]));
    expect(ds.map((d) => [d.callee, d.window, d.childLoaded])).toEqual([['team/a', 1, true], ['team/b', 2, false]]);
    expect(ds[0]).toMatchObject({ caller: 'boss', durationMs: 7000, result: 'result text', childTokens: 1010 + 4000, childStartContext: 5000 });
    expect(delegationsOf(parent, new Map(), { wholeSession: true }).map((d) => d.window)).toEqual([0, 0]); // a resumed subagent session is one request
    expect(subtreeTokens(parent, new Map([['ses_kid', child]]))).toBeGreaterThan(5000);
    expect(startContext(child)).toBe(5000);
  });

  it('turnGaps reports pauses between turns, not overlaps', () => {
    const s = session([U('a'), A('b', { offsetMs: 0, durationMs: 1000 }), A('c', { offsetMs: 5000, durationMs: 1000 }), A('d', { offsetMs: 6000 })]);
    expect(turnGaps(s).filter((g) => g.gapMs > 1000).map((g) => [g.turnIndex, g.gapMs])).toEqual([[2, 4000]]);
  });
});

describe('subagent-rework', () => {
  const rounds = (n: number): MsgSpec[] => [U('go'), ...Array.from({ length: n }, (_, i) => call('team/matcher', `round ${i} of the same job`, { durationMs: 2000 }))];
  it('fires from the third round of the same subagent for one request, with the cost of the later rounds', () => {
    expect(only(session(rounds(2)), 'subagent-rework')).toEqual([]);
    const [f] = only(session(rounds(3)), 'subagent-rework');
    expect(f).toMatchObject({ rule: 'subagent-rework', category: 'loop', severity: 'warning', related: [1, 2, 3] });
    expect(f!.title).toContain('3 rounds');
    expect(f!.impact?.ms).toBe(4000);
  });
  it('calls of one turn are fan-out, not rounds; separate requests of a human are not rework; a resumed subagent session counts as one request', () => {
    const sideBySide = session([U('go'), A('', { tools: [task('team/m', 'a', 'ok'), task('team/m', 'b', 'ok'), task('team/m', 'c', 'ok')] })]);
    expect(only(sideBySide, 'subagent-rework')).toEqual([]);
    const separate = session([U('1'), call('team/m', 'a'), U('2'), call('team/m', 'b'), U('3'), call('team/m', 'c')]);
    expect(only(separate, 'subagent-rework')).toEqual([]);
    expect(only(separate, 'subagent-rework', { root: false })).toHaveLength(1);
  });
});

describe('delegation-without-session', () => {
  it('reports child sessions that are not imported; warning when more than 30% are missing, info otherwise', () => {
    const many = session([U('go'), call('team/a', 'p', { child: 'ses_m1' }), call('team/b', 'p', { child: 'ses_m2' })]);
    const [f] = only(many, 'delegation-without-session');
    expect(f).toMatchObject({ category: 'reliability', severity: 'warning' });
    expect(f!.title).toBe('2 of 2 subagent session(s) not imported');
    const kid = session([U('x'), A('ok')], 'ses_m1');
    const some = session([U('go'), call('team/a', 'p', { child: 'ses_m1' }), call('team/b', 'p', { child: 'ses_m2' }), call('team/c', 'p', { child: 'ses_m3' }), call('team/d', 'p', { child: 'ses_m4' }), call('team/e', 'p', { child: 'ses_m5' }), call('team/f', 'p', { child: 'ses_m6' }), call('team/g', 'p', { child: 'ses_m7' }), call('team/h', 'p', { child: 'ses_m8' }), call('team/i', 'p', { child: 'ses_m9' }), call('team/j', 'p', { child: 'ses_m10' })]);
    const loaded = new Map(Array.from({ length: 9 }, (_, i) => [`ses_m${i + 1}`, session([U('x'), A('ok')], `ses_m${i + 1}`)] as const));
    loaded.set('ses_m1', kid);
    expect(only(some, 'delegation-without-session', { loaded })[0]).toMatchObject({ severity: 'info', title: '1 of 10 subagent session(s) not imported' });
    expect(only(session([U('go'), A('hi')]), 'delegation-without-session')).toEqual([]);
  });
});

describe('idle-gap', () => {
  const gap = 11 * 60_000;
  it('a pause between agent turns is a stall (warning, with its cost); before a message of the user it is waiting for the human (info)', () => {
    const stall = session([U('go'), A('a', { offsetMs: 1000, durationMs: 1000 }), A('b', { offsetMs: 2000 + gap })]);
    const [f] = only(stall, 'idle-gap');
    expect(f).toMatchObject({ severity: 'warning', turnIndex: 2 });
    expect(f!.impact?.ms).toBe(gap);
    const human = session([U('go'), A('a', { offsetMs: 1000, durationMs: 1000 }), { ...U('thanks'), offsetMs: 2000 + gap }]);
    expect(only(human, 'idle-gap')[0]).toMatchObject({ severity: 'info' });
    expect(only(human, 'idle-gap')[0]!.impact).toBeUndefined();
    expect(only(human, 'idle-gap', { root: false })).toEqual([]); // the "user" of a subagent session is its parent agent
    expect(only(session([U('go'), A('a', { offsetMs: 1000, durationMs: 1000 }), A('b', { offsetMs: 60_000 })]), 'idle-gap')).toEqual([]);
  });
});

describe('sequential-independent-delegations', () => {
  it('flags delegations in consecutive turns that do not use each other’s results, with the time parallel runs would save', () => {
    const s = session([U('go'), call('team/a', 'summarise the cart module', { durationMs: 20_000 }), call('team/b', 'check the tariff list', { durationMs: 30_000 })]);
    const [f] = only(s, 'sequential-independent-delegations');
    expect(f).toMatchObject({ severity: 'info', category: 'latency', related: [1, 2] });
    expect(f!.impact).toMatchObject({ ms: 20_000, estimated: true });
  });
  it('stays silent when the later prompt quotes the earlier result, when calls already run together, or when the saving is tiny', () => {
    const dependent = session([U('go'), call('team/a', 'find the files', { durationMs: 20_000 }, 'see src/cart/order_service.ts and src/cart/cart_model.ts'), call('team/b', 'edit src/cart/order_service.ts and src/cart/cart_model.ts', { durationMs: 30_000 })]);
    expect(only(dependent, 'sequential-independent-delegations')).toEqual([]);
    const together = session([U('go'), A('', { tools: [task('team/a', 'x', 'ok', { durationMs: 20_000 }), task('team/b', 'y', 'ok', { durationMs: 30_000 })] })]);
    expect(only(together, 'sequential-independent-delegations')).toEqual([]);
    const tiny = session([U('go'), call('team/a', 'x', { durationMs: 1000 }), call('team/b', 'y', { durationMs: 2000 })]);
    expect(only(tiny, 'sequential-independent-delegations')).toEqual([]);
  });
});

describe('delegation-fanout', () => {
  it('fires from eight delegations for one request', () => {
    const calls = (n: number) => A('', { tools: Array.from({ length: n }, (_, i) => task(`team/w${i % 3}`, `job ${i}`, 'ok')) });
    expect(only(session([U('go'), calls(7)]), 'delegation-fanout')).toEqual([]);
    expect(only(session([U('go'), calls(8)]), 'delegation-fanout')[0]).toMatchObject({ severity: 'info', title: '8 delegations for one request' });
  });
});

describe('unvalidated-final-artifact', () => {
  const expectFor = (raw: unknown) => buildExpectLookup(undefined, [], sanitizeExpect(raw).expect);
  const write = (path: string): MsgSpec => A('', { tools: [{ tool: 'write', input: { filePath: path }, output: 'ok' }] });
  it('needs the configuration; then it fires when the last write is not followed by a validator (agent, tool or command)', () => {
    const bad = session([U('go'), write('a.spec'), A('done')]);
    expect(only(bad, 'unvalidated-final-artifact')).toEqual([]); // not configured: silent
    const cfg = expectFor({ validateAfterWrite: { validators: ['gauge-spec-validator', 'gauge validate'] } });
    expect(only(bad, 'unvalidated-final-artifact', { expect: cfg })[0]).toMatchObject({ severity: 'warning', category: 'reliability', turnIndex: 1 });
    const byAgent = session([U('go'), write('a.spec'), call('shared/gauge-spec-validator', 'check it'), A('done')]);
    expect(only(byAgent, 'unvalidated-final-artifact', { expect: cfg })).toEqual([]);
    const byCommand = session([U('go'), write('a.spec'), A('', { tools: [{ tool: 'bash', input: { command: 'gauge validate specs/' }, output: 'ok' }] })]);
    expect(only(byCommand, 'unvalidated-final-artifact', { expect: cfg })).toEqual([]);
    const staleValidation = session([U('go'), call('shared/gauge-spec-validator', 'check'), write('a.spec')]); // validated before the last change
    expect(only(staleValidation, 'unvalidated-final-artifact', { expect: cfg })).toHaveLength(1);
    expect(only(session([U('go'), A('nothing written')]), 'unvalidated-final-artifact', { expect: cfg })).toEqual([]);
  });
  it('a bad configuration is reported, never silently applied', () => {
    expect(sanitizeExpect({ validateAfterWrite: { validators: [] } }).ignored.join(' ')).toContain('at least one validator');
    expect(sanitizeExpect({ validateAfterWrite: { validators: ['v'], bogus: ['x'] } }).ignored.join(' ')).toContain('bogus');
    expect(sanitizeExpect({ validateAfterWrite: 'v' }).expect.validateAfterWrite).toBeUndefined();
  });
});

describe('catalogue', () => {
  it('the six new rules are documented', () => {
    for (const id of ['subagent-rework', 'delegation-without-session', 'idle-gap', 'sequential-independent-delegations', 'delegation-fanout', 'unvalidated-final-artifact']) {
      expect(RULE_BY_ID.get(id)?.recommendation.length).toBeGreaterThan(20);
    }
  });
});
