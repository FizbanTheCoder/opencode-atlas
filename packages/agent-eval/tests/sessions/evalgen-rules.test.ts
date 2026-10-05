import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeSessions } from '../../src/sessions/analyze.js';
import { buildExpectLookup } from '../../src/sessions/expect.js';
import { generateEvalDrafts } from '../../src/sessions/evalgen.js';
import { structureFromGraph } from '../../src/sessions/link.js';
import { parseSession } from '../../src/sessions/parse.js';
import { loadEvalSpec } from '../../src/eval/spec-loader.js';
import type { Session } from '../../src/sessions/model.js';
import { jsonExport, type MsgSpec } from './builders.js';
import { miniGraph } from './graph-builder.js';

const session = (id: string, messages: MsgSpec[], info: Record<string, unknown> = {}): Session => parseSession(JSON.stringify(jsonExport(id, messages, info)));
const U = (text: string): MsgSpec => ({ role: 'user', text });
const A = (text: string, extra: Partial<MsgSpec> = {}): MsgSpec => ({ role: 'assistant', text, ...extra });
const NOW = () => '2026-10-05T12:00:00.000Z';

const PL = 'Proszę o przygotowanie testu dla procesu zamówienia, który sprawdza koszyk i płatność, ale tylko dla klienta mobilnego.';

describe('eval drafts from the S25 rules', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'evalgen-rules-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const draftOf = (s: Session[], opts: Parameters<typeof analyzeSessions>[1] = {}) => {
    const a = analyzeSessions(s, { now: NOW, ...opts });
    return generateEvalDrafts(s, a.findings, { now: NOW }).find((d) => d.agent === 'orchestrator')!;
  };

  it('turns language, marker, secret, missing-step, skipped-stage and phantom-file findings into assertions the real loader accepts', () => {
    const structure = structureFromGraph(miniGraph());
    const expect_ = buildExpectLookup(structure, [{ agent: 'agent:orchestrator', kind: 'skill', target: 'guard', evidence: 'Always load guard' }], { stages: ['PLAN', 'CHECKPOINT_A', 'CHECKPOINT_B'], agents: { orchestrator: { requireDelegations: ['team/validator'], requireTools: ['todowrite'] } } });
    const s = session('ses_rules0001', [
      U(PL + ' key sk-ant-abcdefghijklmnopqrstuvwx'),
      A('STATE phase: PLAN', { agent: 'orchestrator' }),
      A('STATE phase: CHECKPOINT_B', { agent: 'orchestrator' }),
      A('I have prepared the test for the order flow and the cart, and I created `specs/order.spec` with <thinking>my notes</thinking> and everything is ready now.', { agent: 'orchestrator' }),
    ]);
    const d = draftOf([s], { graph: miniGraph(), expect: expect_ });
    const a = d.spec.test_cases[0]!.assert;
    expect(a).toContainEqual({ type: 'llm-judge', rubric: expect.stringContaining('same language') });
    expect(a).toContainEqual({ type: 'not_contains', value: '<thinking>' });
    expect(a).toContainEqual({ type: 'not_contains', value: 'sk-ant-' });
    expect(a).toContainEqual({ type: 'invocation', expect_skills: ['guard'] });
    expect(a).toContainEqual({ type: 'invocation', expect_subagents: ['team/validator'] });
    expect(a).toContainEqual({ type: 'invocation', expect_tools: ['todowrite'] });
    expect(a).toContainEqual({ type: 'contains', value: 'phase: CHECKPOINT_A' });
    expect(a).toContainEqual({ type: 'file_exists', file: 'specs/order.spec' });
    expect(d.covers).toEqual(expect.arrayContaining(['language-mismatch', 'internal-marker-leak', 'secret-in-output', 'expected-step-missing', 'stage-skipped', 'claimed-file-not-written']));
    // the generated YAML is a valid spec for the real loader
    mkdirSync(join(dir, 'drafts'));
    writeFileSync(join(dir, 'drafts', d.fileName), d.yaml);
    const spec = loadEvalSpec(join(dir, 'drafts', d.fileName));
    expect(spec.test_cases[0]!.assert.length).toBe(a.length);
  });

  it('what no assertion can express is listed as not covered, with the reason', () => {
    const s = session('ses_rules0002', [U('go'), A('', { agent: 'orchestrator', tools: [{ tool: 'bash', input: { command: 'git push --force' }, output: 'x' }, { tool: 'bash', input: { command: 'cat /x' }, output: 'cat: /x: Permission denied', status: 'error' }] }), A('Done.', { agent: 'orchestrator' })]);
    const d = draftOf([s]);
    expect(d.notCovered.map((n) => n.rule)).toEqual(expect.arrayContaining(['destructive-command', 'permission-denied']));
    expect(d.notCovered.find((n) => n.rule === 'destructive-command')!.why).toContain('permissions');
  });

  it('an expected step of a subagent is not put into the orchestrator spec', () => {
    const lookup = buildExpectLookup(structureFromGraph(miniGraph()), [], { agents: { 'team/analyzer': { requireTools: ['read'] } } });
    const root = session('ses_rules0003', [U('go'), A('', { agent: 'orchestrator', tools: [{ tool: 'task', input: { subagent_type: 'team/analyzer', prompt: 'p', description: 'd' }, output: 'ok' }] }), A('Done.', { agent: 'orchestrator' })]);
    const kid = session('ses_rules0003k', [U('x'), A('fine', { agent: 'team/analyzer' })], { agent: 'team/analyzer' });
    const d = draftOf([root, kid], { graph: miniGraph(), expect: lookup });
    expect(d.spec.test_cases[0]!.assert).not.toContainEqual({ type: 'invocation', expect_tools: ['read'] });
  });
});
