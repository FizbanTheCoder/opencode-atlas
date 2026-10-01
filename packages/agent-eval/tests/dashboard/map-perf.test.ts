import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AtlasGraph } from 'opencode-atlas';
import { DEFAULT_FILTERS, applyFilters, coverageReport, makeSyntheticGraph, toCytoscapeElements, type CyElements } from '../../src/dashboard/lib/atlas-client.js';
import { dashboardDir } from './map-fixtures.js';

const WELES = 'C:/Users/lzie2/src/1und1/weles-js'; // read-only client project (see docs/tasks/README.md)

/** cytoscape + dagre live in the dashboard's node_modules (pnpm strict layout) → resolve from there. */
const dashboardRequire = createRequire(dashboardDir + '/package.json');

// Minimal structural types: cytoscape's own typings live in the dashboard package, not here.
interface HeadlessNode { data(key: string): unknown }
interface HeadlessCore {
  layout(opts: Record<string, unknown>): { one(evt: string, cb: () => void): void; run(): void };
  nodes(): { filter(fn: (n: HeadlessNode) => boolean): { length: number } };
  edges(): { length: number };
  destroy(): void;
}
interface CytoscapeFactory {
  (opts: Record<string, unknown>): HeadlessCore;
  use(ext: unknown): void;
}

interface HeadlessResult {
  elementsMs: number;
  layoutMs: number;
  nodes: number;
  edges: number;
}

async function headlessLayout(graph: AtlasGraph): Promise<HeadlessResult> {
  const t0 = performance.now();
  const els: CyElements = toCytoscapeElements(graph, applyFilters(graph, DEFAULT_FILTERS));
  const elementsMs = performance.now() - t0;
  const cytoscape = (await import(dashboardRequire.resolve('cytoscape'))).default as CytoscapeFactory;
  const dagre = (await import(dashboardRequire.resolve('cytoscape-dagre'))).default as unknown;
  cytoscape.use(dagre);
  // best of two runs: the first one pays dagre's JIT warm-up, and the full suite runs files in parallel
  let layoutMs = Number.POSITIVE_INFINITY;
  let nodes = 0;
  let edges = 0;
  for (let run = 0; run < 2; run++) {
  const t1 = performance.now();
  const cy = cytoscape({
    headless: true,
    styleEnabled: false,
    elements: [
      ...els.nodes.map((n) => ({ group: 'nodes' as const, data: { ...n.data, size: 30 }, classes: n.classes })),
      ...els.edges.map((e) => ({ group: 'edges' as const, data: { ...e.data }, classes: e.classes })),
    ],
  });
  await new Promise<void>((resolve) => {
    const layout = cy.layout({ name: 'dagre', rankDir: 'LR', ranker: 'tight-tree', nodeSep: 18, rankSep: 70, animate: false, fit: false });
    layout.one('layoutstop', () => resolve());
    layout.run();
  });
  layoutMs = Math.min(layoutMs, performance.now() - t1);
  nodes = cy.nodes().filter((n: HeadlessNode) => !n.data('isGroup')).length;
  edges = cy.edges().length;
  cy.destroy();
  }
  return { elementsMs, layoutMs, nodes, edges };
}

describe('synthetic graph (300 nodes)', () => {
  const g = makeSyntheticGraph(300);

  it('is deterministic, consistent and has problems to show', () => {
    expect(g.nodes).toHaveLength(300);
    expect(JSON.stringify(makeSyntheticGraph(300))).toBe(JSON.stringify(g));
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(ids.size).toBe(300);
    for (const e of g.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
    expect(new Set(g.nodes.map((n) => n.group)).size).toBe(10);
    expect(g.edges.some((e) => e.source === 'llm')).toBe(true);
    expect(g.edges.some((e) => (e.source as string) === 'runtime')).toBe(true);
    const cov = coverageReport(g);
    expect(cov.totals.total).toBeGreaterThan(100);
    expect(cov.totals.failing).toBeGreaterThan(0);
    expect(cov.totals.uncovered.length).toBeGreaterThan(0);
    expect(g.issues.some((i) => i.severity === 'error')).toBe(true);
  });

  it('elements + headless dagre layout of 300 nodes stay within the first-render budget (generous bound: CI / parallel suite)', async () => {
    const r = await headlessLayout(g);
    console.log(`[map-perf] synthetic 300: elements ${r.elementsMs.toFixed(1)} ms, dagre layout ${r.layoutMs.toFixed(0)} ms (${r.nodes} nodes, ${r.edges} edges)`);
    expect(r.nodes).toBe(300);
    expect(r.elementsMs).toBeLessThan(100);
    expect(r.layoutMs).toBeLessThan(6000); // measured ~300 ms alone, ~1.3 s with the suite in parallel, >2.5 s with other workloads on the machine (2026-10-01)
  });
});

describe.skipIf(!existsSync(WELES))('weles-js (real project, read-only)', () => {
  it('builds the graph and lays it out headless', async () => {
    const { buildGraph, loadConfig } = await import('opencode-atlas');
    const t0 = performance.now();
    const graph = await buildGraph(WELES, await loadConfig(WELES));
    const scanMs = performance.now() - t0;
    const r = await headlessLayout(graph);
    console.log(`[map-perf] weles-js: scan ${scanMs.toFixed(0)} ms, elements ${r.elementsMs.toFixed(1)} ms, dagre layout ${r.layoutMs.toFixed(0)} ms (${r.nodes} nodes, ${r.edges} edges, ${graph.issues.length} issues)`);
    expect(r.nodes).toBe(graph.nodes.length);
    expect(r.layoutMs).toBeLessThan(6000);
  }, 30_000);
});
