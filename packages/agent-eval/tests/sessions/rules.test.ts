import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS } from '../../src/sessions/findings.js';
import { parseSession } from '../../src/sessions/parse.js';
import { looksLikeJson, runRules, taskResult, type StructureLookup } from '../../src/sessions/rules.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';

const session = (messages: MsgSpec[], id = 'ses_t'): Session => parseSession(JSON.stringify(jsonExport(id, messages)));
const rulesOf = (s: Session, structure?: StructureLookup, loaded: ReadonlyMap<string, Session> = new Map()) => runRules(s, loaded, structure, DEFAULT_THRESHOLDS);
const only = (s: Session, rule: string, structure?: StructureLookup) => rulesOf(s, structure).filter((f) => f.rule === rule);
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });

describe('communication rules', () => {
  it('final-reply-json: a user-facing reply that is a JSON document; prose, fenced prose and tool turns are fine', () => {
    const bad = session([U('go'), A('{"status":"completed","specFile":"a.spec","findingsFile":"a.json"}')]);
    const [f] = only(bad, 'final-reply-json');
    expect(f).toMatchObject({ severity: 'warning', category: 'communication', turnIndex: 1, agent: 'orchestrator' });
    expect(f!.evidence).toContain('{"status":"completed"');
    expect(only(session([U('go'), A('Done. The spec was created.')]), 'final-reply-json')).toEqual([]);
    expect(only(session([U('go'), A('{"x":1}', { tools: [{ tool: 'bash', input: {}, output: 'x' }] })]), 'final-reply-json')).toEqual([]); // a mid-flow turn, not an answer
    expect(only(session([U('go'), A('```json\n{"a":1}\n```')]), 'final-reply-json')).toHaveLength(1);
    expect(looksLikeJson('{"a":')).toBe(false);
    // a short header line followed by the document is still a dump; prose with an example JSON block is not
    expect(looksLikeJson('STATE phase: DONE | cycle: 1/3\n{"status":"completed","a":1}')).toBe(true);
    expect(looksLikeJson('Here is what I did and why, in some detail. '.repeat(10) + '\n{"example":1}\nAnd that is it.')).toBe(false);
    expect(looksLikeJson('The result looks like this:\n{"status":"ok"}\nLet me know if you need anything else, I can explain every field of it in detail now.')).toBe(false);
    expect(looksLikeJson('[1,2,3]')).toBe(true);
  });

  it('user-confusion: a bare “?” after a reply; real answers like A/C/E and long messages are not confusion; after raw JSON it is an error', () => {
    expect(only(session([U('go'), A('Choose: A) accept C) change'), U('A'), A('ok')]), 'user-confusion')).toEqual([]);
    const plain = only(session([U('go'), A('Done.'), U('?')]), 'user-confusion');
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ severity: 'warning', turnIndex: 2, related: [1] });
    const afterJson = only(session([U('go'), A('{"status":"completed","a":1,"b":2}'), U('?'), A('Done.')]), 'user-confusion');
    expect(afterJson[0]).toMatchObject({ severity: 'error' });
    expect(afterJson[0]!.detail).toContain('raw JSON');
    expect(only(session([U('go'), A('Done.'), U('why is the cart empty after checkout, please explain in detail')]), 'user-confusion')).toEqual([]);
    expect(only(session([U('go'), A('Done.'), U('co?')]), 'user-confusion')).toHaveLength(1);
  });

  it('no-final-answer: the session ends on a turn without text', () => {
    expect(only(session([U('go'), A('', { tools: [{ tool: 'bash', input: {}, output: 'x' }] })]), 'no-final-answer')).toHaveLength(1);
    expect(only(session([U('go'), A('Done.')]), 'no-final-answer')).toEqual([]);
  });
});

describe('rules about what the user sees apply to root sessions only', () => {
  it('a subagent session replying with JSON is the contract, not a flaw (root=false skips final-reply-json, user-confusion, no-final-answer)', () => {
    const child = session([U('analyse'), A('{"status":"ok","a":1,"b":2}'), U('?'), A('')], 'ses_child');
    const asChild = runRules(child, new Map(), undefined, DEFAULT_THRESHOLDS, false);
    expect(asChild.filter((f) => ['final-reply-json', 'user-confusion', 'no-final-answer'].includes(f.rule))).toEqual([]);
    const asRoot = runRules(child, new Map(), undefined, DEFAULT_THRESHOLDS, true);
    expect(asRoot.map((f) => f.rule)).toEqual(expect.arrayContaining(['final-reply-json', 'user-confusion', 'no-final-answer']));
  });
});

describe('contract and reliability rules', () => {
  it('subagent-contract-violation: “JSON only” prompt answered with prose, fences, empty or broken JSON; valid JSON passes', () => {
    const prompt = 'Do X. Return JSON only per contract.';
    const mk = (out: string) => session([U('go'), A('', { tools: [task('team/composer', prompt, out)] })]);
    expect(only(mk('{"a":1}'), 'subagent-contract-violation')).toEqual([]);
    expect(only(mk('Here is the result: {"a":1}'), 'subagent-contract-violation')[0]!.detail).toMatch(/starts with prose/);
    expect(only(mk('```json\n{"a":1}\n```'), 'subagent-contract-violation')[0]!.detail).toMatch(/code fence/);
    expect(only(mk(''), 'subagent-contract-violation')[0]!.detail).toMatch(/empty/);
    expect(only(mk('{"a":1,'), 'subagent-contract-violation')[0]!.detail).toMatch(/not valid JSON/);
    // a prompt that does not ask for JSON is not judged
    expect(only(session([U('go'), A('', { tools: [task('team/composer', 'Describe it.', 'plain prose')] })]), 'subagent-contract-violation')).toEqual([]);
    expect(taskResult('<task id="x" state="completed">\n<task_result>\n{"a":1}\n</task_result>\n</task>')).toBe('{"a":1}');
  });

  it('task-not-completed: a task that ended in another state', () => {
    const s = session([U('go'), A('', { tools: [{ tool: 'task', input: { subagent_type: 'x', prompt: 'p' }, output: '<task id="ses_z" state="error">\nboom\n</task>' }] })]);
    expect(only(s, 'task-not-completed')[0]).toMatchObject({ severity: 'error', tool: 'task → x' });
  });

  it('tool-error: status error or an error pattern; bash scripts are named; harmless output is ignored', () => {
    const s = session([U('go'), A('', { tools: [
      { tool: 'bash', input: { command: 'node scripts/check.js --all' }, output: 'Error: boom\n  at x', status: 'completed' },
      { tool: 'read', input: { filePath: 'a.md' }, output: 'File not found: a.md' },
      { tool: 'read', input: { filePath: 'b.md' }, output: 'all fine', status: 'error' },
      { tool: 'glob', input: {}, output: 'src/index.ts' },
    ] })]);
    const f = only(s, 'tool-error');
    expect(f).toHaveLength(3);
    expect(f[0]!.title).toBe('Script failed: scripts/check.js');
    expect(f.map((x) => x.severity).sort()).toEqual(['info', 'warning', 'warning']); // pattern in a non-bash tool = info
  });
});

describe('loop rules', () => {
  it('repeated-tool-call: identical input ≥ 3 times (≥ 2 for delegations); different inputs are not repeats; impact is estimated', () => {
    const same = { tool: 'read', input: { filePath: 'x.md' }, output: 'x'.repeat(400) };
    const s = session([U('go'), A('', { tools: [same, { ...same }, { ...same }, { tool: 'read', input: { filePath: 'y.md' }, output: 'y' }] })]);
    const f = only(s, 'repeated-tool-call');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', impact: { estimated: true } });
    expect(f[0]!.title).toContain('3×');
    expect(f[0]!.impact!.tokens).toBeGreaterThan(0);
    const delegations = session([U('go'), A('', { tools: [task('a', 'same prompt', '{}'), task('a', 'same prompt', '{}')] }), A('', { tools: [task('a', 'other prompt', '{}')] })]);
    expect(only(delegations, 'repeated-tool-call')).toHaveLength(1);
    expect(only(session([U('go'), A('', { tools: [same, { ...same }] })]), 'repeated-tool-call')).toEqual([]); // below the threshold for plain tools
  });

  it('ping-pong: needs 3 full rounds by default — a normal “compose → validate → persist → validate” hand-off is not a loop', () => {
    const call = (to: string, n: number) => A('', { tools: [task(to, `prompt ${n}`, '{}')] });
    const handoff = session([U('go'), call('composer', 1), call('validator', 2), call('composer', 3), call('validator', 4)]);
    expect(only(handoff, 'ping-pong')).toEqual([]);
    const loop = session([U('go'), ...[1, 2, 3, 4, 5, 6].map((n) => call(n % 2 ? 'composer' : 'validator', n))]);
    const f = only(loop, 'ping-pong');
    expect(f).toHaveLength(1);
    expect(f[0]!.title).toMatch(/composer ⇄ validator \(3 rounds\)/);
  });

  it('retry-without-change: a failing call repeated with identical input', () => {
    const fail = { tool: 'bash', input: { command: 'node a.js' }, output: 'Error: no', status: 'error' as const };
    expect(only(session([U('go'), A('', { tools: [fail, { ...fail }] })]), 'retry-without-change')).toHaveLength(1);
    expect(only(session([U('go'), A('', { tools: [fail, { ...fail, input: { command: 'node b.js' } }] })]), 'retry-without-change')).toEqual([]);
  });

  it('cycle-limit-reached: the agent’s own cycle counter hit its limit', () => {
    expect(only(session([U('go'), A('STATE phase: FIX | cycle: 3/3')]), 'cycle-limit-reached')).toHaveLength(1);
    expect(only(session([U('go'), A('STATE phase: FIX | cycle: 2/3')]), 'cycle-limit-reached')).toEqual([]);
  });
});

describe('token and latency rules', () => {
  const big = (n: number) => `${'The cart payload block with product lines and tariff data. '.repeat(Math.ceil(n / 55))}`.slice(0, n);

  it('duplicate-payload: a large block repeated across delegation prompts, with an estimated token waste', () => {
    const shared = big(4000);
    const s = session([U('go'), A('', { tools: [task('a', `Task A. ${shared}`, '{}'), task('b', `Task B. ${shared} extra`, '{}'), task('c', 'tiny prompt', '{}')] })]);
    const f = only(s, 'duplicate-payload');
    expect(f).toHaveLength(1);
    expect(f[0]!.impact!.tokens).toBeGreaterThan(500);
    expect(f[0]!.related!.length).toBe(1); // both calls are in the same turn
    expect(only(session([U('go'), A('', { tools: [task('a', 'short A', '{}'), task('b', 'short B', '{}')] })]), 'duplicate-payload')).toEqual([]);
  });

  it('large-tool-output / large-prompt', () => {
    const s = session([U('go'), A('', { tools: [{ tool: 'read', input: {}, output: 'x'.repeat(25_000) }, task('a', 'p'.repeat(9000), '{}')] })]);
    expect(only(s, 'large-tool-output')).toHaveLength(1);
    expect(only(s, 'large-prompt')).toHaveLength(1);
  });

  it('context-bloat, low-cache-hit and reasoning-heavy use measured counts only (skipped for estimated markdown tokens)', () => {
    const s = session([U('go'), A('a', { tokens: { input: 130_000, output: 100, reasoning: 5000, cacheRead: 0 } }), A('b', { tokens: { input: 1000, output: 100, reasoning: 0 } })]);
    expect(only(s, 'context-bloat')).toHaveLength(1);
    expect(only(s, 'low-cache-hit')).toHaveLength(1);
    expect(only(s, 'reasoning-heavy')).toHaveLength(1);
    const cached = session([U('go'), A('a', { tokens: { input: 5000, output: 100, cacheRead: 125_000 } })]);
    expect(only(cached, 'context-bloat')).toHaveLength(1); // input + cache read is the context size
    expect(only(cached, 'low-cache-hit')).toEqual([]);
  });

  it('slow-turn: far above the median and above the absolute floor', () => {
    const turns: MsgSpec[] = [U('go'), A('a', { durationMs: 5000 }), A('b', { durationMs: 6000 }), A('c', { durationMs: 7000 }), A('d', { durationMs: 150_000 })];
    const f = only(session(turns), 'slow-turn');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ turnIndex: 4, severity: 'warning' });
    expect(only(session([U('go'), A('a', { durationMs: 5000 }), A('b', { durationMs: 6000 }), A('c', { durationMs: 30_000 })]), 'slow-turn')).toEqual([]);
  });
});

describe('structure rules', () => {
  const structure: StructureLookup = {
    hasAgent: (n) => ['orchestrator', 'team/analyzer'].includes(n),
    declaresDelegation: (from, to) => from === 'orchestrator' && to === 'team/analyzer',
  };
  it('unknown-subagent (error) and undeclared-delegation (warning) need the graph; declared calls pass', () => {
    const s = session([U('go'), A('', { agent: 'orchestrator', tools: [task('team/analyzer', 'p', '{}'), task('ghost', 'p', '{}')] }), A('', { agent: 'team/analyzer', tools: [task('orchestrator', 'p2', '{}')] })]);
    expect(rulesOf(s).filter((f) => f.category === 'structure')).toEqual([]); // no graph → silent
    const f = rulesOf(s, structure).filter((x) => x.category === 'structure');
    expect(f.map((x) => `${x.rule}:${x.tool}`).sort()).toEqual(['undeclared-delegation:task → orchestrator', 'unknown-subagent:task → ghost']);
    expect(f.find((x) => x.rule === 'unknown-subagent')!.severity).toBe('error');
  });
});

describe('stage and agent attribution on findings', () => {
  it('a finding carries the agent and the stage in force (the stage announced earlier, for tool calls)', () => {
    const s = session([U('go'), A('STATE phase: PLAN'), A('', { tools: [{ tool: 'bash', input: { command: 'node s.js' }, output: 'Error: x' }] }), A('STATE phase: BUILD')]);
    const f = only(s, 'tool-error')[0]!;
    expect(f).toMatchObject({ turnIndex: 2, stage: 'PLAN', agent: 'orchestrator' });
  });
});
