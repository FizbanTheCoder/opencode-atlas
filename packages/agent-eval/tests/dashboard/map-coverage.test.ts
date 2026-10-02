import { describe, it, expect } from 'vitest';
import { applyRuntimeLocally, coverageReport, coverageState, nodeEvalStatus, nodeHasOwnSpec, nodeIsIndirect, nodeIsStub } from '../../src/dashboard/lib/atlas-client.js';
import { loadSmall } from './map-fixtures.js';

describe('coverageReport / coverageState', () => {
  const { graph, runtime } = loadSmall();
  const overlaid = applyRuntimeLocally(graph, runtime);

  it('classifies nodes into covered / indirect / uncovered / failing; only agent/command/skill are coverable', () => {
    const byId = new Map(overlaid.nodes.map((n) => [n.id, n]));
    expect(coverageState(byId.get('agent:test-wizard')!)).toBe('covered');
    expect(coverageState(byId.get('agent:test-wizard/test-wizard-composer')!)).toBe('failing');
    expect(coverageState(byId.get('skill:gauge-spec-guard')!)).toBe('uncovered');
    // S22: only a smoke stub of its own → 'stub', never covered; a failing stub run is still failing; the flag needs own specs
    expect(coverageState(byId.get('agent:test-summoner')!)).toBe('stub');
    expect(nodeIsStub(byId.get('agent:test-summoner')!)).toBe(true);
    expect(nodeHasOwnSpec(byId.get('agent:test-summoner')!)).toBe(true);
    expect(coverageState({ ...byId.get('agent:test-summoner')!, meta: { evals: { specs: ['evals/x.eval.yaml'], cases: 1, stub: true, lastRun: { runId: 'r', status: 'fail', passRate: 0, timestamp: 't' } } } })).toBe('failing');
    expect(coverageState({ ...byId.get('agent:test-summoner')!, meta: { evals: { specs: [], cases: 0, stub: true } } })).toBe('uncovered');
    // S10: expected by test-wizard's spec, no spec of its own → a separate state, neither covered nor uncovered
    expect(coverageState(byId.get('command:summon')!)).toBe('indirect');
    expect(nodeEvalStatus(byId.get('command:summon')!)).toBe('indirect');
    expect(nodeIsIndirect(byId.get('command:summon')!)).toBe(true);
    expect(nodeHasOwnSpec(byId.get('command:summon')!)).toBe(false);
    expect(nodeHasOwnSpec(byId.get('agent:test-wizard')!)).toBe(true);
    // an indirect node whose orchestrator spec is red is failing
    const summonFailing = { ...byId.get('command:summon')!, meta: { evals: { specs: [], cases: 0, indirect: true, indirectSpecs: ['evals/x.eval.yaml'], lastRun: { runId: 'r', status: 'fail', passRate: 0 } } } };
    expect(coverageState(summonFailing)).toBe('failing');
    // indirectSpecs without the flag is still indirect
    expect(coverageState({ ...byId.get('command:summon')!, meta: { evals: { specs: [], cases: 0, indirectSpecs: ['evals/x.eval.yaml'] } } })).toBe('indirect');
    expect(coverageState(byId.get('plugin:.opencode/plugins/notify.js')!)).toBe('n/a');
    expect(coverageState(byId.get('external:skill:code-review')!)).toBe('n/a');
  });

  it('without runtime everything coverable is uncovered (visible, not silent)', () => {
    const r = coverageReport(graph);
    expect(r.totals).toMatchObject({ total: 5, covered: 0, stub: 0, indirect: 0, pct: 0, failing: 0, neverInvoked: 0 });
    expect(r.totals.uncovered).toHaveLength(5);
    expect(r.totals.indirectNodes).toHaveLength(0);
  });

  it('per group: total / covered / indirect / % / failing / never-invoked — indirect is its own bucket, not in the %', () => {
    const r = coverageReport(overlaid, 'group');
    // test-summoner has only a stub: its own bucket, not in the %, and its never-invoked delegations are info (not counted)
    expect(r.totals).toMatchObject({ total: 5, covered: 1, stub: 1, indirect: 1, pct: 20, failing: 1, neverInvoked: 1 });
    expect(r.totals.uncovered.map((n) => n.id).sort()).toEqual(['skill:gauge-spec-guard']);
    expect(r.totals.stubNodes.map((n) => n.id)).toEqual(['agent:test-summoner']);
    expect(r.totals.indirectNodes.map((n) => n.id)).toEqual(['command:summon']);
    const rows = Object.fromEntries(r.rows.map((row) => [row.key, row]));
    expect(rows['test-wizard']).toMatchObject({ total: 3, covered: 1, indirect: 0, pct: 33, failing: 1, neverInvoked: 1 });
    expect(rows['test-wizard']!.uncovered.map((n) => n.id)).toEqual(['skill:gauge-spec-guard']);
    expect(rows['test-wizard']!.failingNodes.map((n) => n.id)).toEqual(['agent:test-wizard/test-wizard-composer']);
    expect(rows['test-summoner']).toMatchObject({ total: 2, covered: 0, stub: 1, indirect: 1, pct: 0, failing: 0, neverInvoked: 0 });
    expect(rows['test-summoner']!.uncovered.map((n) => n.id)).toEqual([]);
    expect(rows['test-summoner']!.stubNodes.map((n) => n.id)).toEqual(['agent:test-summoner']);
    expect(rows['test-summoner']!.indirectNodes.map((n) => n.id)).toEqual(['command:summon']);
    expect(r.rows.map((row) => row.key)).toEqual(['test-summoner', 'test-wizard']);
  });

  it('per kind', () => {
    const r = coverageReport(overlaid, 'kind');
    const rows = Object.fromEntries(r.rows.map((row) => [row.key, row]));
    expect(rows['agent']).toMatchObject({ total: 3, covered: 1, stub: 1, failing: 1 });
    expect(rows['skill']).toMatchObject({ total: 1, covered: 0, neverInvoked: 1 });
    expect(rows['command']).toMatchObject({ total: 1, covered: 0, indirect: 1 });
    expect(r.byKind).toEqual({ agent: { covered: 1, stub: 1, indirect: 0, total: 3 }, skill: { covered: 0, stub: 0, indirect: 0, total: 1 }, command: { covered: 0, stub: 0, indirect: 1, total: 1 } });
  });
});
