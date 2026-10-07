import { describe, expect, it } from 'vitest';
import { buildAdvice, formatAdvice, sanitizePrices } from '../../src/sessions/advice.js';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { formatAnalysis } from '../../src/sessions/service.js';
import type { Session } from '../../src/sessions/model.js';
import { parseSession } from '../../src/sessions/parse.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

/** A parent that calls the same subagent in `n` rounds; each child session starts with 20k tokens of context. */
function reworkTree(n: number): Session[] {
  const kids = Array.from({ length: n }, (_, i) => session(`ses_kid${i}`, [U('job'), A('done', { agent: 'team/matcher', tokens: { input: 2000, output: 100, cacheRead: 18_000 } })], { agent: 'team/matcher' }));
  const parent = session('ses_parent', [
    U('do the whole thing'),
    ...kids.map((k, i) => A('', { agent: 'boss', durationMs: 5000, tokens: { input: 500, output: 20 }, tools: [task('team/matcher', `round ${i}`, 'ok', { child: k.id, durationMs: 4000 })] })),
    A('All done.', { agent: 'boss' }),
  ], { agent: 'boss' });
  return [parent, ...kids];
}

describe('savings and speed advice', () => {
  it('merge-calls: the repeated start-up context of the later rounds, as a measured range with caveats and a check', () => {
    const r = analyzeSessions(reworkTree(4));
    const a = r.advice.items.find((x) => x.kind === 'merge-calls')!;
    expect(a).toBeDefined();
    expect(a.counted).toBe(true);
    expect(a.confidence).toBe('estimated');
    expect(a.saving.tokens).toEqual({ min: 30_000, max: 60_000 }); // 3 later rounds × 20k start-up context, 50-100%
    expect(a.caveats.length).toBeGreaterThanOrEqual(2);
    expect(a.verify.length).toBeGreaterThan(10);
    expect(a.evidence).toHaveLength(3);
  });

  it('a suggestion that rests on the same sessions is listed as an alternative and is not added to the total twice', () => {
    const r = analyzeSessions(reworkTree(4));
    const cap = r.advice.items.find((x) => x.kind === 'cap-rounds')!;
    expect(cap.counted).toBe(false);
    expect(cap.alternativeTo).toContain('merge-calls');
    const merge = r.advice.items.find((x) => x.kind === 'merge-calls')!;
    expect(r.advice.total.tokens.max).toBeGreaterThanOrEqual(merge.saving.tokens!.max);
    const countedMax = r.advice.items.filter((x) => x.counted).reduce((n, x) => n + (x.saving.tokens?.max ?? 0), 0);
    expect(r.advice.total.tokens.max).toBe(countedMax);
  });

  it('shrink-context leaves out sessions whose start-up context a higher-priority suggestion already counts', () => {
    const r = analyzeSessions(reworkTree(4));
    const shrink = r.advice.items.find((x) => x.kind === 'shrink-context' && x.agent === 'team/matcher');
    // all four matcher sessions are claimed by merge-calls (3 later rounds) except the first round
    expect(shrink?.sessionIds ?? []).not.toContain('ses_kid3');
  });

  it('unimported subagent sessions give only a rough, honest hypothesis', () => {
    const parent = reworkTree(3)[0]!;
    const r = analyzeSessions([parent]);
    const a = r.advice.items.find((x) => x.kind === 'merge-calls');
    expect(a?.confidence).toBe('hypothesis');
    expect(a?.caveats.join(' ')).toContain('Import the subagent sessions');
  });

  it('parallelize: independent delegations in consecutive turns give a time range, marked as a hypothesis', () => {
    const s = session('ses_p', [
      U('go'),
      A('', { tools: [task('team/a', 'summarise the cart module', 'ok', { durationMs: 20_000 })] }),
      A('', { tools: [task('team/b', 'check the tariff list', 'ok', { durationMs: 30_000 })] }),
    ]);
    const r = analyzeSessions([s]);
    const a = r.advice.items.find((x) => x.kind === 'parallelize')!;
    expect(a.saving.ms).toEqual({ min: 10_000, max: 20_000 });
    expect(a.confidence).toBe('hypothesis');
    expect(r.advice.total.ms.max).toBe(20_000);
  });

  it('a clean session gets no suggestions and the text says so', () => {
    const r = analyzeSessions([session('ses_clean', [U('hi'), A('hello')])]);
    expect(r.advice.items).toEqual([]);
    expect(formatAdvice(r.advice)).toContain('No savings or speed suggestions');
    expect(r.advice.total).toEqual({ tokens: { min: 0, max: 0 }, ms: { min: 0, max: 0 } });
  });

  it('cheaper-model needs a price table and always warns that quality is not measured', () => {
    const small = (id: string): Session => session(id, [U('tag it'), A('tagged', { tokens: { input: 20_000, output: 500 } })], { agent: 'team/tagger', model: { id: 'big', providerID: 'p' } });
    const sessions = [small('ses_t1'), small('ses_t2')];
    expect(analyzeSessions(sessions).advice.items.some((x) => x.kind === 'cheaper-model')).toBe(false);
    const prices = { 'model-x': { input: 10, output: 30 }, cheap: { input: 1, output: 3 } };
    const none = buildAdvice(sessions, [], { prices });
    expect(none.items.some((x) => x.kind === 'cheaper-model')).toBe(false); // the sessions' model is not in the table
    const withModel = sessions.map((s) => ({ ...s, model: 'model-x' }));
    const [a] = buildAdvice(withModel, [], { prices }).items.filter((x) => x.kind === 'cheaper-model');
    expect(a).toBeDefined();
    expect(a!.confidence).toBe('hypothesis');
    expect(a!.saving.costUsd!.max).toBeGreaterThan(0);
    expect(a!.caveats.join(' ')).toContain('NOT measured');
  });

  it('the analysis text includes the advice; a bad price table is reported, never applied', () => {
    const r = analyzeSessions(reworkTree(4));
    const text = formatAnalysis(r, 'md');
    expect(text).toContain('Savings and speed');
    expect(text).toContain('Caution:');
    const bad = sanitizePrices({ ok: { input: 1, output: 2 }, broken: { input: 'x' }, neg: { input: -1, output: 1 } });
    expect(Object.keys(bad.prices)).toEqual(['ok']);
    expect(bad.ignored).toHaveLength(2);
    expect(sanitizePrices('nope').ignored[0]).toContain('must be an object');
  });
});
