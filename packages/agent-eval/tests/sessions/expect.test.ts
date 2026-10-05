import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { buildExpectLookup, loadObligations, mineObligations, sanitizeExpect } from '../../src/sessions/expect.js';
import { structureFromGraph } from '../../src/sessions/link.js';
import { parseSession } from '../../src/sessions/parse.js';
import { analyzeStored } from '../../src/sessions/service.js';
import { projectKey, putSession } from '../../src/sessions/store.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, task, type MsgSpec } from './builders.js';
import { miniGraph } from './graph-builder.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const skill = (name: string) => ({ tool: 'skill', input: { name } });

const INSTRUCTIONS = [
  '---',
  'description: Orchestrator',
  'permission: { task: { "*": allow } }',
  '---',
  '# Orchestrator',
  'You coordinate the flow.',
  '- Always load the skill `guard` before you delegate anything.',
  '- If the user asks for a summary, you must delegate to team/validator.',
  '- Never use the skill guard for read-only questions.',
  '- **team/analyzer** — every call MUST include `mode` and the spec path.',
  'You may call team/analyzer when more context is needed.',
  'Zawsze wywołaj team/validator na końcu.',
].join('\n');

describe('sanitizeExpect', () => {
  it('keeps valid settings and reports everything else', () => {
    const r = sanitizeExpect({ stages: ['PLAN', 'BUILD'], mineInstructions: false, agents: { orchestrator: { requireSkills: ['guard'], forbidTools: ['bash'], oops: 1 }, bad: 'x' }, extra: 1 });
    expect(r.expect).toEqual({ stages: ['PLAN', 'BUILD'], mineInstructions: false, agents: { orchestrator: { requireSkills: ['guard'], forbidTools: ['bash'] } } });
    expect(r.ignored.sort()).toEqual(['agents.bad (must be an object)', 'agents.orchestrator.oops (unknown setting)', 'extra (unknown setting)']);
    expect(sanitizeExpect(undefined)).toEqual({ expect: {}, ignored: [] });
    expect(sanitizeExpect([1]).ignored).toHaveLength(1);
    expect(sanitizeExpect({ stages: 'PLAN' }).ignored[0]).toContain('stages');
  });
});

describe('mineObligations', () => {
  it('finds only unconditional, positive requirements that name a skill / delegation the agent declares', () => {
    const body = INSTRUCTIONS.replace(/^---[\s\S]*?---\n/, '');
    const found = mineObligations(body, { skills: ['guard'], delegations: ['team/analyzer', 'team/validator'] });
    expect(found.map((f) => `${f.kind}:${f.target}`).sort()).toEqual(['delegation:team/validator', 'skill:guard']);
    expect(found.find((f) => f.target === 'guard')!.evidence).toContain('Always load the skill');
    expect(found.find((f) => f.target === 'team/validator')!.evidence).toContain('Zawsze'); // the conditional English line is skipped, the Polish one counts
    // not declared → not mined, even when the text demands it
    expect(mineObligations(body, { skills: [], delegations: [] })).toEqual([]);
  });
});

describe('loadObligations', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'sess-expect-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('reads the agent files of the graph (never writes) and ignores missing ones', () => {
    mkdirSync(join(root, '.opencode', 'agents'), { recursive: true });
    writeFileSync(join(root, '.opencode', 'agents', 'orchestrator.md'), INSTRUCTIONS);
    const o = loadObligations(root, structureFromGraph(miniGraph()));
    expect(o.map((x) => `${x.agent}|${x.kind}|${x.target}`).sort()).toEqual(['agent:orchestrator|delegation|team/validator', 'agent:orchestrator|skill|guard']);
  });
});

describe('expected-step-missing and forbidden-tool-used', () => {
  const structure = structureFromGraph(miniGraph());
  const mined = [{ agent: 'agent:orchestrator', kind: 'skill' as const, target: 'guard', evidence: 'Always load the skill `guard` before you delegate anything.' }];

  it('reports a required skill that was never loaded, with the instruction as evidence — and stays silent when it was loaded', () => {
    const lookup = buildExpectLookup(structure, mined, {});
    const missing = session('ses_m', [U('go'), A('Done.', { agent: 'orchestrator' })]);
    const r = analyzeSessions([missing], { graph: miniGraph(), expect: lookup });
    const f = r.findings.find((x) => x.rule === 'expected-step-missing')!;
    expect(f).toMatchObject({ category: 'structure', severity: 'warning', agent: 'orchestrator' });
    expect(f.title).toBe('orchestrator did not load the skill guard');
    expect(f.detail).toContain('Always load the skill');
    const loaded = session('ses_ok', [U('go'), A('', { agent: 'orchestrator', tools: [skill('guard')] }), A('Done.', { agent: 'orchestrator' })]);
    expect(analyzeSessions([loaded], { graph: miniGraph(), expect: lookup }).findings.filter((x) => x.rule === 'expected-step-missing')).toEqual([]);
    expect(analyzeSessions([missing], { graph: miniGraph() }).findings.filter((x) => x.rule === 'expected-step-missing')).toEqual([]); // no expectations, no finding
  });

  it('config requirements: delegation, tool, and forbidden tool; names resolve like in the graph (short names, case)', () => {
    const lookup = buildExpectLookup(structure, [], { agents: { orchestrator: { requireDelegations: ['analyzer'], requireTools: ['todowrite'], forbidTools: ['bash'] } } });
    const s = session('ses_c', [U('go'), A('', { agent: 'orchestrator', tools: [{ tool: 'bash', input: { command: 'ls' } }, task('team/validator', 'p', 'ok')] }), A('Done.', { agent: 'orchestrator' })]);
    const f = analyzeSessions([s], { graph: miniGraph(), expect: lookup }).findings;
    expect(f.filter((x) => x.rule === 'expected-step-missing').map((x) => x.title).sort()).toEqual(['orchestrator did not delegate to analyzer', 'orchestrator did not use the tool todowrite']);
    expect(f.filter((x) => x.rule === 'forbidden-tool-used').map((x) => x.tool)).toEqual(['bash']);
    const good = session('ses_g', [U('go'), A('', { agent: 'orchestrator', tools: [{ tool: 'todowrite', input: {} }, task('team/analyzer', 'p', 'ok')] }), A('Done.', { agent: 'orchestrator' })]);
    expect(analyzeSessions([good], { graph: miniGraph(), expect: lookup }).findings.filter((x) => x.rule === 'expected-step-missing' || x.rule === 'forbidden-tool-used')).toEqual([]);
  });

  it('an agent that did not run in the session is not blamed; a subagent session is checked against that subagent', () => {
    const lookup = buildExpectLookup(structure, [], { agents: { 'team/analyzer': { requireTools: ['read'] }, orchestrator: { requireSkills: ['guard'] } } });
    const root = session('ses_r', [U('go'), A('', { agent: 'orchestrator', tools: [skill('guard'), task('team/analyzer', 'p', 'ok', { child: 'ses_k' })] }), A('Done.', { agent: 'orchestrator' })]);
    const kid = session('ses_k', [U('x'), A('fine', { agent: 'team/analyzer' })], { agent: 'team/analyzer' });
    const f = analyzeSessions([root, kid], { graph: miniGraph(), expect: lookup }).findings.filter((x) => x.rule === 'expected-step-missing');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ sessionId: 'ses_k', agent: 'team/analyzer' });
  });
});

describe('stage order', () => {
  const lookup = buildExpectLookup(undefined, [], { stages: ['PLAN', 'CHECKPOINT_A', 'CHECKPOINT_B', 'DONE'] });
  const run = (...stages: string[]) => session('ses_st', [U('go'), ...stages.map((s) => A(`STATE phase: ${s}`, { agent: 'orchestrator' }))]);
  const rules = (s: Session, root = true) => analyzeSessions([s], { expect: lookup }).findings.filter((f) => f.rule === 'stage-skipped' || f.rule === 'stage-out-of-order').map((f) => `${f.rule}:${f.title}`);

  it('flags a stage that never appeared before a later one, and a stage that came out of order; loops back are fine', () => {
    expect(rules(run('PLAN', 'CHECKPOINT_A', 'CHECKPOINT_B', 'DONE'))).toEqual([]);
    expect(rules(run('PLAN', 'CHECKPOINT_B'))).toEqual(['stage-skipped:Stage CHECKPOINT_A was skipped']);
    expect(rules(run('PLAN', 'CHECKPOINT_B', 'CHECKPOINT_A'))).toEqual(expect.arrayContaining(['stage-out-of-order:Stage CHECKPOINT_A appeared after a later stage']));
    expect(rules(run('PLAN', 'CHECKPOINT_A', 'PLAN', 'CHECKPOINT_A', 'CHECKPOINT_B'))).toEqual([]); // a retry cycle revisits stages
    expect(rules(run('OTHER'))).toEqual([]); // unknown stages say nothing
  });
});

describe('analyzeStored with expectations', () => {
  let dir: string;
  let project: string;
  const key = projectKey('C:/work/proj');
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sess-exp-store-')); project = mkdtempSync(join(tmpdir(), 'sess-exp-proj-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }); });

  it('merges mined and configured expectations, reports invalid config and honours mineInstructions: false', async () => {
    mkdirSync(join(project, '.opencode', 'agents'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'agents', 'orchestrator.md'), INSTRUCTIONS);
    putSession(dir, key, session('ses_a', [U('go'), A('Done.', { agent: 'orchestrator' })]));
    const withMined = await analyzeStored(dir, key, { ids: ['ses_a'], graph: miniGraph(), project, expect: { stages: ['PLAN'], bogus: 1 } });
    expect(withMined.analysis.findings.filter((f) => f.rule === 'expected-step-missing').map((f) => f.title).sort()).toEqual(['orchestrator did not delegate to team/validator', 'orchestrator did not load the skill guard']);
    expect(withMined.warning).toContain('bogus');
    const off = await analyzeStored(dir, key, { ids: ['ses_a'], graph: miniGraph(), project, expect: { mineInstructions: false } });
    expect(off.analysis.findings.filter((f) => f.rule === 'expected-step-missing')).toEqual([]);
  });
});
