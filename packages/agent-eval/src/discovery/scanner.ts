import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectMap } from '../types.js';
import { parseAgentsMd } from './agents-md-parser.js';
import { atlasToProjectMap, buildProjectGraph } from './atlas-adapter.js';

/**
 * Scan a project's `.opencode/` directory (and `opencode.json`) to discover
 * agents, skills, commands and scripts, and build the dependency graph.
 *
 * Delegates to opencode-atlas (`buildGraph`) — the single static scanner shared
 * with `atlas scan|lint|render` — and converts the graph with
 * `atlasToProjectMap`. `AGENTS.md` hard invariants are still parsed here
 * because atlas treats AGENTS.md only as an instruction file.
 */
export async function scanProject(cwd: string): Promise<ProjectMap> {
  const root = resolve(cwd);
  const graph = await buildProjectGraph(root);
  const agentsMdPath = join(root, 'AGENTS.md');
  const agentsMd = existsSync(agentsMdPath) ? parseAgentsMd(agentsMdPath) : null;
  return atlasToProjectMap(graph, agentsMd);
}

export { atlasToProjectMap, buildProjectGraph } from './atlas-adapter.js';
