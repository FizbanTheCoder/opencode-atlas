import { Command } from 'commander';
import { resolve } from 'node:path';
import { getRenderer, type AtlasGraph, type RenderOptions } from 'opencode-atlas';
import { scanProject } from '../discovery/scanner.js';
import type { ProjectIssue, ProjectMap } from '../types.js';

export interface MapCliOptions {
  dir: string;
  json?: boolean;
  graph?: boolean;
  lint?: boolean;
  atlasJson?: boolean;
  fence?: boolean;
}

/**
 * Mermaid for the project — the same renderer `atlas render --format mermaid` uses,
 * so `agent-eval map --graph` and atlas produce identical output for one project.
 */
export async function renderMermaidGraph(graph: AtlasGraph, fence = true): Promise<string> {
  const renderer = getRenderer('mermaid');
  const options = { out: 'atlas.mermaid', fence } as RenderOptions & { fence: boolean };
  const result = await renderer.render(graph, options);
  return result.files[0]?.content ?? '';
}

/** One line per lint issue: `error  rule  node  path:line  message`. */
export function formatIssue(issue: ProjectIssue): string {
  const where = issue.path ? `${issue.path}${issue.line !== undefined ? `:${issue.line}` : ''}` : '';
  const node = issue.nodeId ?? '';
  return [issue.severity.padEnd(7), issue.rule.padEnd(30), node, where, issue.message]
    .filter((part, i) => i < 2 || part !== '')
    .join('  ');
}

export function countIssues(issues: ProjectIssue[]): { errors: number; warnings: number; info: number } {
  let errors = 0;
  let warnings = 0;
  let info = 0;
  for (const i of issues) {
    if (i.severity === 'error') errors += 1;
    else if (i.severity === 'warning') warnings += 1;
    else info += 1;
  }
  return { errors, warnings, info };
}

/** Human-readable project map (default `map` output). */
export function formatProjectMap(map: ProjectMap, cwd: string): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`Project Map — ${cwd}`);
  lines.push('');

  lines.push(`Agents (${map.agents.length}):`);
  for (const a of map.agents) {
    const subs = a.subagents.length > 0 ? ` → [${a.subagents.join(', ')}]` : '';
    const sk = a.skills.length > 0 ? ` (skills: ${a.skills.join(', ')})` : '';
    const mode = a.mode ? ` [${a.mode}]` : '';
    lines.push(`  ${a.name}${mode}${subs}${sk}`);
  }

  lines.push('');
  lines.push(`Skills (${map.skills.length}):`);
  if (map.skills.length > 0) lines.push(`  ${map.skills.map((s) => s.name).join(', ')}`);

  lines.push('');
  lines.push(`Commands (${map.commands.length}):`);
  if (map.commands.length > 0) {
    lines.push(`  ${map.commands.map((c) => (c.agent ? `${c.name} (→ ${c.agent})` : c.name)).join(', ')}`);
  }

  lines.push('');
  lines.push(`Scripts (${map.scripts.length}):`);
  const missing = map.scripts.filter((s) => !s.exists);
  if (map.scripts.length > 0) lines.push(`  ${map.scripts.map((s) => s.name).join(', ')}`);
  if (missing.length > 0) lines.push(`  ! referenced but missing: ${missing.map((s) => s.name).join(', ')}`);

  if (map.agentsMd) {
    lines.push('');
    lines.push(`AGENTS.md: ${map.agentsMd.hardInvariants.length} hard invariants`);
    for (const inv of map.agentsMd.hardInvariants) lines.push(`  • ${inv}`);
  }

  lines.push('');
  lines.push(`Dependencies (${map.dependencies.length}):`);
  for (const d of map.dependencies) {
    const llm = d.source === 'llm' ? ' (llm)' : '';
    lines.push(`  ${d.from} --[${d.type}]--> ${d.to}${llm}`);
  }

  const c = countIssues(map.issues);
  lines.push('');
  if (map.issues.length === 0) {
    lines.push('Lint: no issues');
  } else {
    lines.push(`Lint: ${c.errors} error(s), ${c.warnings} warning(s), ${c.info} info — run with --lint to list them`);
  }
  lines.push('');
  return lines.join('\n');
}

export function formatLint(map: ProjectMap): string {
  const c = countIssues(map.issues);
  const lines = map.issues.map(formatIssue);
  lines.push('');
  lines.push(`${map.issues.length} issue(s): ${c.errors} error(s), ${c.warnings} warning(s), ${c.info} info`);
  return lines.join('\n');
}

export const mapCommand = new Command('map')
  .description('Discover and map project agents, skills, commands and scripts (via opencode-atlas)')
  .option('--dir <path>', 'Project directory to scan', '.')
  .option('--json', 'Output the ProjectMap as JSON')
  .option('--graph', 'Output the atlas Mermaid graph (same as `atlas render --format mermaid --fence`)')
  .option('--no-fence', 'With --graph: omit the ```mermaid fence')
  .option('--lint', 'List atlas lint issues; exit code 1 when there are errors')
  .option('--atlas-json', 'Output the raw atlas graph JSON (graph.json)')
  .action(async (opts: MapCliOptions) => {
    const cwd = resolve(opts.dir);
    const map = await scanProject(cwd);
    const graph = map.graph as AtlasGraph;

    if (opts.atlasJson) {
      console.log(JSON.stringify(graph, null, 2));
      return;
    }

    if (opts.json) {
      const { graph: _graph, ...rest } = map;
      console.log(JSON.stringify(rest, null, 2));
      return;
    }

    if (opts.graph) {
      process.stdout.write(await renderMermaidGraph(graph, opts.fence !== false));
      return;
    }

    if (opts.lint) {
      console.log(formatLint(map));
      if (countIssues(map.issues).errors > 0) process.exitCode = 1;
      return;
    }

    console.log(formatProjectMap(map, cwd));
  });
