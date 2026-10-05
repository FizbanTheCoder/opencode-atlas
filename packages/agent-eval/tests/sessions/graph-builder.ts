import type { AtlasGraph } from 'opencode-atlas';

/** A tiny atlas graph: orchestrator → team/analyzer and team/validator (declared), orchestrator declares the skill `guard`. */
export function miniGraph(): AtlasGraph {
  const node = (id: string, kind: string, name: string, p: string) => ({ id, kind, name, path: p, summary: '', meta: {} });
  const edge = (from: string, to: string, kind: string) => ({ from, to, kind, source: 'static', confidence: 1, evidence: 'x' });
  return {
    version: 1,
    projectRoot: 'C:/proj',
    generatedAt: '2026-01-01T00:00:00.000Z',
    nodes: [
      node('agent:orchestrator', 'agent', 'orchestrator', '.opencode/agents/orchestrator.md'),
      node('agent:team/analyzer', 'agent', 'team/analyzer', '.opencode/agents/team/analyzer.md'),
      node('agent:team/validator', 'agent', 'team/validator', '.opencode/agents/team/validator.md'),
      node('skill:guard', 'skill', 'guard', '.opencode/skills/guard/SKILL.md'),
    ],
    edges: [
      edge('agent:orchestrator', 'agent:team/analyzer', 'delegates-to'),
      edge('agent:orchestrator', 'agent:team/validator', 'delegates-to'),
      edge('agent:orchestrator', 'skill:guard', 'uses-skill'),
    ],
    issues: [],
    meta: {},
  } as unknown as AtlasGraph;
}
