import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import type { AtlasGraph } from 'opencode-atlas';
import { runAssertions } from '../../src/assertions/engine.js';
import type { Judge } from '../../src/assertions/judge.js';
import type { AssertionDef, TraceEntry } from '../../src/types.js';

const graph: AtlasGraph = {
  version: 1,
  projectRoot: 'C:/proj',
  generatedAt: 'now',
  nodes: [
    { id: 'agent:orchestrator', kind: 'agent', name: 'orchestrator', meta: { deniedWrites: ['src/core/**'] } },
    { id: 'agent:calc-helper', kind: 'agent', name: 'calc-helper', meta: {} },
  ],
  edges: [{ from: 'agent:orchestrator', to: 'agent:calc-helper', kind: 'delegates-to', source: 'static', confidence: 1 }],
  issues: [],
  meta: { externalPlugins: [], externalTools: [], instructions: [] },
};

const trace: TraceEntry[] = [
  { timestamp: 0, duration: 0, type: 'subagent', name: 'calc-helper', agent: 'calc-helper', parentAgent: 'orchestrator', input: '17+25', output: '42' },
  { timestamp: 0, duration: 0, type: 'file_write', name: 'write', input: 'C:/proj/src/core/model.ts', agent: 'orchestrator' },
];

const judge: Judge = { evaluate: async () => '{"score":1,"pass":true,"reason":"fine","violations":[]}' };

describe('runAssertions — S7 assertion types', () => {
  it('dispatches trajectory-judge, delegation, no-forbidden-writes and atlas-consistency', async () => {
    const defs: AssertionDef[] = [
      { type: 'trajectory-judge', rubric: 'delegates arithmetic' },
      { type: 'delegation', expect_delegations: [{ from: 'orchestrator', to: 'calc-helper' }] },
      { type: 'no-forbidden-writes' },
      { type: 'atlas-consistency' },
    ];
    const results = await runAssertions('42 DONE', trace, defs, { judge, cwd: 'C:/proj', agent: 'orchestrator', graph });
    expect(results.map((r) => r.type)).toEqual(['trajectory-judge', 'delegation', 'no-forbidden-writes', 'atlas-consistency']);
    expect(results[0]!.passed).toBe(true);
    expect(results[1]!.passed).toBe(true);
    // atlas deniedWrites of the primary agent forbid src/core/**
    expect(results[2]!.passed).toBe(false);
    expect(results[2]!.message).toContain('src/core/model.ts');
    expect(results[3]!.passed).toBe(true);
  });

  it('uses the spec globs for no-forbidden-writes without needing a graph or cwd', async () => {
    const [r] = await runAssertions('x', trace, [{ type: 'no-forbidden-writes', forbid_paths: ['docs/**'] }]);
    expect(r!.passed).toBe(true);
  });

  it('reports a missing graph for atlas-consistency when there is no project dir', async () => {
    const [r] = await runAssertions('x', trace, [{ type: 'atlas-consistency' }], { agent: 'orchestrator' });
    expect(r!.passed).toBe(false);
    expect(r!.message).toMatch(/needs the atlas graph/);
  });

  it('builds the graph from cwd when the caller passes none (fixture project)', async () => {
    const cwd = fileURLToPath(new URL('../../examples/orchestrator-project', import.meta.url));
    // The example orchestrator names calc-helper in prose (`calc-helper` → atlas D6 `mentions`), it has no
    // permission.task — so the strict default surfaces exactly that gap, and allow_mentions accepts it.
    const [strict] = await runAssertions('x', trace.slice(0, 1), [{ type: 'atlas-consistency' }], { cwd, agent: 'orchestrator' });
    expect(strict!.passed).toBe(false);
    expect(strict!.message).toContain('orchestrator → calc-helper (delegates-to) — declared only by a prose @mention');
    const [lenient] = await runAssertions('x', trace.slice(0, 1), [{ type: 'atlas-consistency', allow_mentions: true }], {
      cwd,
      agent: 'orchestrator',
    });
    expect(lenient!.passed).toBe(true);
    expect(lenient!.actual).toContain('orchestrator → calc-helper (delegates-to): prose-only');
  });
});
