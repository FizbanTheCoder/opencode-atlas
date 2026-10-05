import type { AtlasGraph } from 'opencode-atlas';
import { buildAtlasNameIndex, resolveAtlasNodeId, type AtlasNameIndex } from '../discovery/atlas-adapter.js';
import type { StructureLookup } from './rules.js';

/**
 * Links session names to the atlas graph (S24): `task.subagent_type` / `turn.agent` → agent node, `skill` loads → skill node,
 * `delegates-to` / `uses-skill` edges → what the architecture *declares*. Names are resolved the way eval specs and run traces
 * are (canonical `folder/name`, short name when unambiguous), so every spelling a session uses lands on the same node.
 */
export interface GraphStructure extends StructureLookup {
  agentId(name: string): string | undefined;
  skillId(name: string): string | undefined;
  /** Agent node ids this agent declares a delegation to. */
  declaredDelegations(agentName: string): string[];
  /** Skill node ids this agent declares. */
  declaredSkills(agentName: string): string[];
  /** Display name of a node id (`agent:a/b` → `a/b`). */
  nodeName(id: string): string;
  /** Path of the node's file, when the graph has one. */
  nodePath(id: string): string | undefined;
  /** All agent node ids of the graph. */
  allAgents(): string[];
}

export function structureFromGraph(graph: AtlasGraph): GraphStructure {
  const index: AtlasNameIndex = buildAtlasNameIndex(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Map<string, Set<string>>>(); // from → kind → targets
  for (const e of graph.edges) {
    const byKind = out.get(e.from) ?? out.set(e.from, new Map()).get(e.from)!;
    (byKind.get(e.kind) ?? byKind.set(e.kind, new Set()).get(e.kind)!).add(e.to);
  }
  const agentId = (name: string): string | undefined => resolveAtlasNodeId(index, 'agent', name);
  const skillId = (name: string): string | undefined => resolveAtlasNodeId(index, 'skill', name);
  const targets = (name: string, kind: 'delegates-to' | 'uses-skill'): string[] => {
    const id = agentId(name);
    return id ? [...(out.get(id)?.get(kind) ?? [])] : [];
  };
  return {
    agentId,
    skillId,
    hasAgent: (name) => agentId(name) !== undefined,
    declaresDelegation(caller, callee) {
      const to = agentId(callee);
      return to !== undefined && targets(caller, 'delegates-to').includes(to);
    },
    declaredDelegations: (name) => targets(name, 'delegates-to').filter((t) => byId.get(t)?.kind === 'agent'),
    declaredSkills: (name) => targets(name, 'uses-skill').filter((t) => byId.get(t)?.kind === 'skill'),
    nodeName: (id) => byId.get(id)?.name ?? id.replace(/^[a-z-]+:/, ''),
    nodePath: (id) => byId.get(id)?.path,
    allAgents: () => graph.nodes.filter((n) => n.kind === 'agent').map((n) => n.id),
  };
}
