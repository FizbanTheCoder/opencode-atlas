import type { AtlasGraph } from 'opencode-atlas';
import type { EvalSpec } from '../types.js';
import {
  buildAtlasNameIndex,
  buildProjectGraph,
  didYouMean,
  resolveAtlasNodeId,
  type AtlasNameIndex,
} from '../discovery/atlas-adapter.js';
import { specLabel } from './suite.js';

export interface SkippedSpec {
  name: string;
  reason: string;
}

export interface SpecWarning {
  name: string;
  message: string;
}

export interface SpecFilterResult {
  specs: EvalSpec[];
  skipped: SkippedSpec[];
  /** Specs that run but whose expectations the static graph says are unlikely to hold. */
  warnings: SpecWarning[];
}

export interface SpecTargetCheck {
  errors: string[];
  warnings: string[];
}

function specName(spec: EvalSpec): string {
  return specLabel(spec);
}

function edgeTargets(graph: AtlasGraph, from: string, kind: 'delegates-to' | 'uses-skill' | 'invokes-command'): Set<string> {
  return new Set(graph.edges.filter((e) => e.from === from && e.kind === kind).map((e) => e.to));
}

/**
 * Check one spec against the atlas graph of the project.
 *
 * Errors (the spec cannot run): its agent / skill / command / parent is not in the
 * project — with a "did you mean" hint (short names of nested agents resolve, typos
 * and ambiguous short names are suggested).
 * Warnings (it runs, but the expectation is statically unreachable): `parent` never
 * delegates to `agent`; `expect_subagents` / `expect_skills` / `expect_commands` name
 * things the agent's prompt and `permission.task` never reference.
 */
export function checkSpecTargets(spec: EvalSpec, graph: AtlasGraph, index: AtlasNameIndex = buildAtlasNameIndex(graph)): SpecTargetCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  let agentId: string | undefined;

  if (spec.audio_agent) {
    // the system under test is a service / command / module, not an agent of this project: nothing to look up in the atlas graph
    if (spec.test_cases.some((tc) => !tc.audio)) errors.push('audio_agent: every test case needs `audio:` (a file or a sentence to say)');
    return { errors, warnings };
  }

  if (spec.mode === 'skill') {
    if (!spec.skill) errors.push('skill mode but no skill name');
    else if (!resolveAtlasNodeId(index, 'skill', spec.skill)) errors.push(`skill "${spec.skill}" not found in project${didYouMean(index, 'skill', spec.skill)}`);
  } else if (spec.mode === 'command') {
    if (!spec.command) errors.push('command mode but no command name');
    else {
      const cmdId = resolveAtlasNodeId(index, 'command', spec.command);
      if (!cmdId) errors.push(`command "${spec.command}" not found in project${didYouMean(index, 'command', spec.command)}`);
      else {
        const viaFrontmatter = [...edgeTargets(graph, cmdId, 'delegates-to')].find((t) => t.startsWith('agent:'));
        if (spec.agent) {
          agentId = resolveAtlasNodeId(index, 'agent', spec.agent);
          if (!agentId) errors.push(`command agent "${spec.agent}" not found in project${didYouMean(index, 'agent', spec.agent)}`);
        } else {
          agentId = viaFrontmatter;
          const cmdNode = graph.nodes.find((n) => n.id === cmdId);
          const declared = typeof cmdNode?.meta['agent'] === 'string' ? (cmdNode.meta['agent'] as string) : undefined;
          if (declared && !agentId) errors.push(`command agent "${declared}" (from ${cmdNode?.path ?? spec.command}) not found in project${didYouMean(index, 'agent', declared)}`);
        }
      }
    }
  } else {
    if (!spec.agent) errors.push('agent is required for this spec');
    else {
      agentId = resolveAtlasNodeId(index, 'agent', spec.agent);
      if (!agentId) errors.push(`agent "${spec.agent}" not found in project${didYouMean(index, 'agent', spec.agent)}`);
    }
    if (spec.parent) {
      const parentId = resolveAtlasNodeId(index, 'agent', spec.parent);
      if (!parentId) errors.push(`parent agent "${spec.parent}" not found in project${didYouMean(index, 'agent', spec.parent)}`);
      else if (agentId && !edgeTargets(graph, parentId, 'delegates-to').has(agentId)) {
        warnings.push(`parent "${spec.parent}" never delegates to "${spec.agent}" in the static graph (no @mention / permission.task) — the task delegation will probably not happen`);
      }
    }
  }

  const delegates = agentId ? edgeTargets(graph, agentId, 'delegates-to') : undefined;
  const skills = agentId ? edgeTargets(graph, agentId, 'uses-skill') : undefined;
  const commands = agentId ? edgeTargets(graph, agentId, 'invokes-command') : undefined;
  for (const tc of spec.test_cases) {
    for (const a of tc.assert) {
      if (a.type !== 'invocation') continue;
      for (const n of a.expect_subagents ?? []) {
        const id = resolveAtlasNodeId(index, 'agent', n);
        if (!id) warnings.push(`${tc.id}: expect_subagents "${n}" is not an agent of this project${didYouMean(index, 'agent', n)} — the assertion can never pass`);
        else if (delegates && !delegates.has(id)) warnings.push(`${tc.id}: expect_subagents "${n}" is not reachable from "${spec.agent ?? spec.command}" in the static graph (no delegates-to edge)`);
      }
      for (const n of a.expect_skills ?? []) {
        const id = resolveAtlasNodeId(index, 'skill', n);
        if (!id) warnings.push(`${tc.id}: expect_skills "${n}" is not a skill of this project${didYouMean(index, 'skill', n)} — the assertion can never pass`);
        else if (skills && !skills.has(id)) warnings.push(`${tc.id}: expect_skills "${n}" is not referenced by "${spec.agent ?? spec.command}" in the static graph (no uses-skill edge)`);
      }
      for (const n of a.expect_commands ?? []) {
        const id = resolveAtlasNodeId(index, 'command', n);
        if (!id) warnings.push(`${tc.id}: expect_commands "${n}" is not a command of this project${didYouMean(index, 'command', n)} — the assertion can never pass`);
        else if (commands && !commands.has(id)) warnings.push(`${tc.id}: expect_commands "${n}" is not invoked by "${spec.agent ?? spec.command}" in the static graph (no invokes-command edge)`);
      }
    }
  }
  return { errors, warnings };
}

/**
 * Drop eval specs that cannot run against `projectDir` because their target is
 * missing from that project (according to the atlas graph), and collect warnings
 * for expectations the static graph cannot satisfy.
 *
 * When `projectDir` is omitted, every spec is kept (no project to check).
 * `graph` may be passed to avoid a second scan; otherwise it is built here.
 */
export async function filterSpecsForProject(
  specs: EvalSpec[],
  projectDir?: string,
  graph?: AtlasGraph,
): Promise<SpecFilterResult> {
  if (!projectDir) {
    return { specs: [...specs], skipped: [], warnings: [] };
  }
  const g = graph ?? (await buildProjectGraph(projectDir));
  const index = buildAtlasNameIndex(g);

  const kept: EvalSpec[] = [];
  const skipped: SkippedSpec[] = [];
  const warnings: SpecWarning[] = [];

  for (const spec of specs) {
    const check = checkSpecTargets(spec, g, index);
    if (check.errors.length > 0) {
      skipped.push({ name: specName(spec), reason: check.errors.join('; ') });
      continue;
    }
    for (const message of check.warnings) warnings.push({ name: specName(spec), message });
    kept.push(spec);
  }

  return { specs: kept, skipped, warnings };
}
