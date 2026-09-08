import type { EvalSpec, TraceEntry } from '../types.js';
import { buildInvocationReport } from '../instrument/invocation-tracker.js';
import { mergeStringLists } from '../storage/json-list.js';

/** Agents, skills, and OpenCode commands observed for one eval run. */
export interface UsedInventory {
  agents: string[];
  skills: string[];
  commands: string[];
}

/**
 * Combine the spec's declared target with what the traces actually invoked.
 *
 * Skill/command *mode* inlines the markdown, so those names count as used even
 * when the agent never `file_read`s them. Runtime loads (SKILL.md / commands
 * path / task-tool subagents / trace.agent) are merged in.
 */
export function collectUsedInventory(
  spec: Pick<EvalSpec, 'agent' | 'skill' | 'parent' | 'command' | 'mode'>,
  traces: TraceEntry[],
): UsedInventory {
  const declaredAgents: string[] = [];
  const declaredSkills: string[] = [];
  const declaredCommands: string[] = [];

  if (spec.agent) declaredAgents.push(spec.agent);
  if (spec.parent) declaredAgents.push(spec.parent);
  if (spec.skill) declaredSkills.push(spec.skill);
  if (spec.command) declaredCommands.push(spec.command);

  const report = buildInvocationReport(traces, spec.agent ?? spec.parent ?? '', [], [], []);
  const traceAgents: string[] = [];
  for (const entry of traces) {
    if (entry.agent) traceAgents.push(entry.agent);
  }

  return {
    agents: mergeStringLists(declaredAgents, report.subagentsCalled, traceAgents),
    skills: mergeStringLists(declaredSkills, report.skillsLoaded),
    commands: mergeStringLists(declaredCommands, report.commandsLoaded),
  };
}
