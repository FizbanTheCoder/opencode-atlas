import { describe, it, expect } from 'vitest';
import type { AtlasGraph } from 'opencode-atlas';
import { applyRuntimeLocally, hasOverlay, nodeEvals, nodeRuntime, type OverlayEdge } from '../../src/dashboard/lib/atlas-client.js';
import { loadSmall } from './map-fixtures.js';

const countRule = (g: AtlasGraph, rule: string) => g.issues.filter((i) => i.rule === rule).length;

describe('applyRuntimeLocally (S5b overlay algorithm, client-side fallback)', () => {
  const { graph, runtime } = loadSmall();
  const out = applyRuntimeLocally(graph, runtime);

  it('is pure and a no-op without runtime or when the overlay is already there', () => {
    expect(applyRuntimeLocally(graph, undefined)).toBe(graph);
    expect(hasOverlay(graph)).toBe(false);
    expect(hasOverlay(out)).toBe(true);
    expect(applyRuntimeLocally(out, runtime)).toBe(out);
    expect(graph.issues).toHaveLength(2); // input untouched
    expect(graph.nodes.find((n) => n.id === 'agent:test-wizard')!.meta['runtime']).toBeUndefined();
  });

  it('copies runtime and evals onto nodes', () => {
    const wizard = out.nodes.find((n) => n.id === 'agent:test-wizard')!;
    expect(nodeRuntime(wizard)?.invocations).toBe(12);
    expect(nodeEvals(wizard)?.specs).toEqual(['evals/test-wizard.eval.yaml']);
    const composer = out.nodes.find((n) => n.id === 'agent:test-wizard/test-wizard-composer')!;
    expect(nodeEvals(composer)?.lastRun?.status).toBe('fail');
  });

  it('annotates observed static edges and adds runtime-only edges with an issue', () => {
    const edges = out.edges as OverlayEdge[];
    const observed = edges.find((e) => e.from === 'agent:test-wizard' && e.to === 'agent:test-wizard/test-wizard-composer')!;
    expect(observed.source).toBe('static');
    expect(observed.meta?.runtime?.invocations).toBe(9);
    const hidden = edges.find((e) => e.from === 'agent:test-wizard' && e.to === 'skill:gauge-spec-guard')!;
    expect(hidden).toBeDefined();
    expect(hidden.source).toBe('runtime');
    expect(hidden.kind).toBe('uses-skill');
    expect(hidden.evidence).toContain('agent-eval: 2 runs');
    expect(countRule(out, 'runtime-undeclared-call')).toBe(1);
    expect(out.issues.find((i) => i.rule === 'runtime-undeclared-call')?.nodeId).toBe('agent:test-wizard');
    expect(out.edges.length).toBe(graph.edges.length + 1);
  });

  it('flags declared-never-invoked only when the source node actually ran', () => {
    const never = out.issues.filter((i) => i.rule === 'declared-never-invoked');
    expect(never.map((i) => i.nodeId).sort()).toEqual(['agent:test-summoner', 'agent:test-summoner', 'skill:gauge-spec-guard']);
    const edges = out.edges as OverlayEdge[];
    // S22: test-summoner ran, but only as a smoke stub → the edge is unverified (info), not dead: neverInvoked stays false
    expect(edges.find((e) => e.from === 'agent:test-summoner' && e.to === 'agent:test-wizard')?.meta?.neverInvoked).toBe(false);
    expect(never.filter((i) => i.nodeId === 'agent:test-summoner').every((i) => i.severity === 'info')).toBe(true);
    expect(never.find((i) => i.nodeId === 'skill:gauge-spec-guard')?.severity).toBe('warning');
    // command:summon never ran → no evidence → no issue
    expect(edges.find((e) => e.from === 'command:summon')?.meta?.neverInvoked).toBeUndefined();
    // mentions edges are never "calls"
    expect(edges.find((e) => e.kind === 'mentions')?.meta?.neverInvoked).toBeUndefined();
  });

  it('reports coverage issues: no-eval-coverage per uncovered agent/command/skill, eval-coverage-indirect for indirect-only nodes, eval-failing for red runs', () => {
    expect(out.issues.filter((i) => i.rule === 'no-eval-coverage').map((i) => i.nodeId).sort()).toEqual(['skill:gauge-spec-guard']);
    // S22: the stub-only node gets an info, its never-invoked delegation is info too (not a dead declaration)
    const stub = out.issues.filter((i) => i.rule === 'eval-coverage-stub');
    expect(stub).toHaveLength(1);
    expect(stub[0]).toMatchObject({ severity: 'info', nodeId: 'agent:test-summoner' });
    expect(stub[0]!.message).toContain('has only a smoke stub (evals/test-summoner.eval.yaml)');
    const summonerNever = out.issues.filter((i) => i.rule === 'declared-never-invoked' && i.nodeId === 'agent:test-summoner');
    expect(summonerNever.length).toBeGreaterThan(0);
    expect(summonerNever.every((i) => i.severity === 'info' && i.message.includes('only its smoke stub ran'))).toBe(true);
    const indirect = out.issues.filter((i) => i.rule === 'eval-coverage-indirect');
    expect(indirect).toHaveLength(1);
    expect(indirect[0]).toMatchObject({ severity: 'warning', nodeId: 'command:summon', path: '.opencode/commands/summon.md' });
    expect(indirect[0]!.message).toContain('command summon is expected by evals/test-wizard.eval.yaml (expect_* / parent) but has no spec of its own');
    expect(indirect[0]!.message).toContain('add evals/<name>.eval.yaml with `command: summon`');
    expect(nodeEvals(out.nodes.find((n) => n.id === 'command:summon')!)).toMatchObject({ specs: [], indirect: true, indirectSpecs: ['evals/test-wizard.eval.yaml'] });
    const failing = out.issues.filter((i) => i.rule === 'eval-failing');
    expect(failing).toHaveLength(1);
    expect(failing[0]!.severity).toBe('error');
    expect(failing[0]!.nodeId).toBe('agent:test-wizard/test-wizard-composer');
    expect(failing[0]!.message).toContain('50%');
  });

  it('turns unmatched names (node keys and the unmatched list) into runtime-unmatched-name warnings', () => {
    const unmatched = out.issues.filter((i) => i.rule === 'runtime-unmatched-name');
    expect(unmatched).toHaveLength(2);
    expect(unmatched.map((i) => i.message).join('\n')).toContain('agent:ghost');
    expect(unmatched.map((i) => i.message).join('\n')).toContain('spec-linter');
    expect(unmatched.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('keeps the original lint issues and writes graph.meta.runtime with coverage totals', () => {
    expect(countRule(out, 'skill-unresolved-reference')).toBe(1);
    expect(countRule(out, 'declared-file-missing')).toBe(1);
    const meta = (out.meta as unknown as { runtime: { source: string; window: { runs: number }; coverage: { covered: number; total: number } } }).runtime;
    expect(meta.source).toBe('agent-eval');
    expect(meta.window.runs).toBe(12);
    expect(meta.coverage).toMatchObject({ covered: 1, stub: 1, indirect: 1, total: 5 });
  });

  it('an indirect node whose orchestrator spec fails gets eval-failing with a message naming the indirect spec (and stays indirect)', () => {
    const rt = { ...runtime, nodes: { 'command:summon': { evals: { specs: [], cases: 0, indirect: true, indirectSpecs: ['evals/test-wizard.eval.yaml'], lastRun: { runId: 'run-z', status: 'fail' as const, passRate: 0.5 } } } }, edges: {}, unmatched: [] };
    const g = applyRuntimeLocally(graph, rt);
    const failing = g.issues.filter((i) => i.rule === 'eval-failing');
    expect(failing).toHaveLength(1);
    expect(failing[0]!.nodeId).toBe('command:summon');
    expect(failing[0]!.message).toContain('is part of a failing eval (evals/test-wizard.eval.yaml: fail, 50% cases passed, run run-z) and has no spec of its own');
    expect(g.issues.filter((i) => i.rule === 'eval-coverage-indirect').map((i) => i.nodeId)).toEqual(['command:summon']);
  });
});
