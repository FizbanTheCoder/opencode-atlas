import { describe, it, expect } from 'vitest';
import type { AtlasGraph } from 'opencode-atlas';
import {
  assertAtlasConsistency,
  collectRuntimeCalls,
  verifyRuntimeCalls,
} from '../../src/assertions/atlas-consistency.js';
import type { TraceEntry } from '../../src/types.js';

const graph: AtlasGraph = {
  version: 1,
  projectRoot: 'C:/proj',
  generatedAt: 'now',
  nodes: [
    { id: 'agent:orchestrator', kind: 'agent', name: 'orchestrator', meta: {} },
    { id: 'agent:calc-helper', kind: 'agent', name: 'calc-helper', meta: {} },
    { id: 'agent:tools/validator', kind: 'agent', name: 'tools/validator', meta: { shortName: 'validator' } },
    { id: 'agent:rogue', kind: 'agent', name: 'rogue', meta: {} },
    { id: 'skill:typescript', kind: 'skill', name: 'typescript', path: '.opencode/skills/typescript/SKILL.md', meta: { dirName: 'typescript' } },
    { id: 'skill:deploy', kind: 'skill', name: 'deploy', path: '.opencode/skills/deploy/SKILL.md', meta: { dirName: 'deploy' } },
    { id: 'script:.opencode/scripts/lint.sh', kind: 'script', name: 'lint.sh', path: '.opencode/scripts/lint.sh', meta: {} },
    { id: 'script:.opencode/scripts/deploy.sh', kind: 'script', name: 'deploy.sh', path: '.opencode/scripts/deploy.sh', meta: {} },
  ],
  edges: [
    { from: 'agent:orchestrator', to: 'agent:calc-helper', kind: 'delegates-to', source: 'static', confidence: 1 },
    { from: 'agent:orchestrator', to: 'agent:rogue', kind: 'mentions', source: 'static', confidence: 1, meta: { direction: 'unknown' } },
    { from: 'agent:orchestrator', to: 'skill:typescript', kind: 'uses-skill', source: 'static', confidence: 1 },
    { from: 'agent:orchestrator', to: 'script:.opencode/scripts/lint.sh', kind: 'runs-script', source: 'static', confidence: 1 },
    // runtime-only edges (from a previous overlay) must not count as declarations
    { from: 'agent:orchestrator', to: 'skill:deploy', kind: 'uses-skill', source: 'runtime', confidence: 1 },
  ],
  issues: [],
  meta: { externalPlugins: [], externalTools: [], instructions: [] },
};

function e(partial: Partial<TraceEntry> & Pick<TraceEntry, 'type' | 'name'>): TraceEntry {
  return { timestamp: 0, duration: 0, ...partial };
}

describe('collectRuntimeCalls', () => {
  it('finds delegations, skill loads (both layouts + Skill tool) and script runs', () => {
    const trace: TraceEntry[] = [
      e({ type: 'subagent', name: 'calc-helper', parentAgent: 'orchestrator' }),
      e({ type: 'file_read', name: 'read', input: 'C:\\proj\\.opencode\\skills\\typescript\\SKILL.md', agent: 'orchestrator' }),
      e({ type: 'file_read', name: 'Read', input: '/proj/.claude/skills/deploy/SKILL.md' }),
      e({ type: 'tool_call', name: 'Skill', input: '{"skill":"typescript"}' }),
      e({ type: 'tool_call', name: 'bash', input: 'bash .opencode/scripts/lint.sh --fix' }),
      e({ type: 'tool_call', name: 'Bash', input: 'sh ./.opencode/scripts/deploy.sh' }),
      e({ type: 'tool_call', name: 'grep', input: 'lint.sh' }),
    ];
    const calls = collectRuntimeCalls(trace, graph, 'orchestrator');
    expect(calls.map((c) => `${c.kind}:${c.from}>${c.to}`)).toEqual([
      'subagent:orchestrator>calc-helper',
      'skill:orchestrator>typescript',
      'skill:orchestrator>deploy',
      'skill:orchestrator>typescript',
      'script:orchestrator>.opencode/scripts/lint.sh',
      'script:orchestrator>.opencode/scripts/deploy.sh',
    ]);
  });

  it('honours the check filter', () => {
    const trace = [e({ type: 'subagent', name: 'calc-helper' }), e({ type: 'tool_call', name: 'bash', input: '.opencode/scripts/lint.sh' })];
    expect(collectRuntimeCalls(trace, graph, 'o', new Set(['scripts'])).map((c) => c.kind)).toEqual(['script']);
  });
});

describe('verifyRuntimeCalls', () => {
  it('classifies declared / prose-only / undeclared / unknown-target, resolving short names', () => {
    const verdicts = verifyRuntimeCalls(
      [
        { kind: 'subagent', from: 'orchestrator', to: 'calc-helper', step: 1 },
        { kind: 'subagent', from: 'orchestrator', to: 'rogue', step: 2 },
        { kind: 'subagent', from: 'orchestrator', to: 'validator', step: 3 },
        { kind: 'subagent', from: 'orchestrator', to: 'ghost', step: 4 },
        { kind: 'skill', from: 'orchestrator', to: 'deploy', step: 5 },
        { kind: 'script', from: 'orchestrator', to: '.opencode/scripts/lint.sh', step: 6 },
      ],
      graph,
    );
    expect(verdicts.map((v) => v.status)).toEqual([
      'declared',
      'prose-only',
      'undeclared',
      'unknown-target',
      'undeclared',
      'declared',
    ]);
    expect(verdicts[2]!.toId).toBe('agent:tools/validator');
  });
});

describe('assertAtlasConsistency', () => {
  it('passes when every runtime call has a static edge', () => {
    const trace = [
      e({ type: 'subagent', name: 'calc-helper', parentAgent: 'orchestrator' }),
      e({ type: 'tool_call', name: 'bash', input: '.opencode/scripts/lint.sh' }),
    ];
    const r = assertAtlasConsistency(trace, {}, { graph, rootAgent: 'orchestrator' });
    expect(r.passed).toBe(true);
    expect(r.type).toBe('atlas-consistency');
    expect(r.actual).toContain('#1 orchestrator → calc-helper (delegates-to): declared');
  });

  it('fails listing undeclared, unknown and prose-only calls', () => {
    const trace = [
      e({ type: 'subagent', name: 'validator', parentAgent: 'orchestrator' }),
      e({ type: 'subagent', name: 'ghost', parentAgent: 'orchestrator' }),
      e({ type: 'subagent', name: 'rogue', parentAgent: 'orchestrator' }),
    ];
    const r = assertAtlasConsistency(trace, {}, { graph, rootAgent: 'orchestrator' });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('#1 orchestrator → validator (delegates-to) — no static edge in the atlas graph');
    expect(r.message).toContain('#2 orchestrator → ghost (delegates-to) — callee unknown to atlas');
    expect(r.message).toContain('#3 orchestrator → rogue (delegates-to) — declared only by a prose @mention');
  });

  it('accepts prose mentions with allow_mentions', () => {
    const trace = [e({ type: 'subagent', name: 'rogue', parentAgent: 'orchestrator' })];
    expect(assertAtlasConsistency(trace, { allow_mentions: true }, { graph, rootAgent: 'orchestrator' }).passed).toBe(true);
  });

  it('attributes nested calls to the nested caller and flags them when undeclared', () => {
    const trace = [
      e({ type: 'subagent', name: 'calc-helper', parentAgent: 'orchestrator' }),
      e({ type: 'subagent', name: 'validator', parentAgent: 'calc-helper' }),
    ];
    const r = assertAtlasConsistency(trace, {}, { graph, rootAgent: 'orchestrator' });
    expect(r.passed).toBe(false);
    expect(r.message).toContain('calc-helper → validator');
  });

  it('fails clearly without a graph and passes on a trace without calls', () => {
    expect(assertAtlasConsistency([], {}).message).toMatch(/needs the atlas graph/);
    const r = assertAtlasConsistency([e({ type: 'tool_call', name: 'grep' })], {}, { graph });
    expect(r.passed).toBe(true);
    expect(r.actual).toMatch(/no subagent/);
  });
});
