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
    expect(edges.find((e) => e.from === 'agent:test-summoner' && e.to === 'agent:test-wizard')?.meta?.neverInvoked).toBe(true);
    // command:summon never ran → no evidence → no issue
    expect(edges.find((e) => e.from === 'command:summon')?.meta?.neverInvoked).toBeUndefined();
    // mentions edges are never "calls"
    expect(edges.find((e) => e.kind === 'mentions')?.meta?.neverInvoked).toBeUndefined();
  });

  it('reports coverage issues: no-eval-coverage per uncovered agent/command/skill, eval-failing for red runs', () => {
    expect(out.issues.filter((i) => i.rule === 'no-eval-coverage').map((i) => i.nodeId).sort()).toEqual(['agent:test-summoner', 'command:summon', 'skill:gauge-spec-guard']);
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
    expect(meta.coverage).toMatchObject({ covered: 1, total: 5 });
  });
});
