import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalSpec } from '../types.js';
import { parseCommandFrontmatter } from './command-prompt.js';
import { specLabel } from './suite.js';

export interface SkippedSpec {
  name: string;
  reason: string;
}

export interface SpecFilterResult {
  specs: EvalSpec[];
  skipped: SkippedSpec[];
}

function specName(spec: EvalSpec): string {
  return specLabel(spec);
}

/**
 * Drop eval specs that cannot run against `projectDir` because the target
 * agent or skill is missing from that project's `.opencode/` tree.
 *
 * When `projectDir` is omitted, every spec is kept (no project to check).
 */
export function filterSpecsForProject(
  specs: EvalSpec[],
  projectDir?: string,
): SpecFilterResult {
  if (!projectDir) {
    return { specs: [...specs], skipped: [] };
  }

  const kept: EvalSpec[] = [];
  const skipped: SkippedSpec[] = [];

  for (const spec of specs) {
    if (spec.mode === 'skill') {
      const skill = spec.skill;
      if (!skill) {
        skipped.push({ name: specName(spec), reason: 'skill mode but no skill name' });
        continue;
      }
      const skillMd = join(projectDir, '.opencode', 'skills', skill, 'SKILL.md');
      if (!existsSync(skillMd)) {
        skipped.push({
          name: specName(spec),
          reason: `skill "${skill}" not found in ${skillMd}`,
        });
        continue;
      }
      kept.push(spec);
      continue;
    }

    if (spec.mode === 'command') {
      const command = spec.command;
      if (!command) {
        skipped.push({ name: specName(spec), reason: 'command mode but no command name' });
        continue;
      }
      const commandMdPath = join(projectDir, '.opencode', 'commands', `${command}.md`);
      if (!existsSync(commandMdPath)) {
        skipped.push({
          name: specName(spec),
          reason: `command "${command}" not found in ${commandMdPath}`,
        });
        continue;
      }
      const commandAgent =
        spec.agent ?? parseCommandFrontmatter(readFileSync(commandMdPath, 'utf-8')).agent;
      if (commandAgent) {
        const agentMd = join(projectDir, '.opencode', 'agents', `${commandAgent}.md`);
        if (!existsSync(agentMd)) {
          skipped.push({
            name: specName(spec),
            reason: `command agent "${commandAgent}" not found in project .opencode/agents`,
          });
          continue;
        }
      }
      kept.push(spec);
      continue;
    }

    const agent = spec.agent;
    if (!agent) {
      skipped.push({ name: specName(spec), reason: 'agent is required for this spec' });
      continue;
    }
    const agentMd = join(projectDir, '.opencode', 'agents', `${agent}.md`);
    if (!existsSync(agentMd)) {
      skipped.push({
        name: specName(spec),
        reason: `agent "${agent}" not found in project .opencode/agents`,
      });
      continue;
    }
    if (spec.parent) {
      const parentMd = join(projectDir, '.opencode', 'agents', `${spec.parent}.md`);
      if (!existsSync(parentMd)) {
        skipped.push({
          name: specName(spec),
          reason: `parent agent "${spec.parent}" not found in project .opencode/agents`,
        });
        continue;
      }
    }
    kept.push(spec);
  }

  return { specs: kept, skipped };
}
