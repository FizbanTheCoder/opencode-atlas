import type { EvalSpec, TraceEntry } from '../types.js';
import { buildInvocationReport } from '../instrument/invocation-tracker.js';
import { mergeStringLists } from '../storage/json-list.js';

/** Agents, skills, OpenCode commands, and models observed for one eval run. */
export interface UsedInventory {
  agents: string[];
  skills: string[];
  commands: string[];
  models: string[];
}

function cleanModel(name: string | undefined): string | null {
  const n = name?.trim() ?? '';
  if (!n || n === 'unknown') return null;
  return n;
}

/**
 * Combine the spec's declared target with what the traces actually invoked.
 *
 * Skill/command *mode* inlines the markdown, so those names count as used even
 * when the agent never `file_read`s them. Runtime loads (SKILL.md / commands
 * path / task-tool subagents / trace.agent) are merged in.
 */
export function collectUsedInventory(
  spec: Pick<EvalSpec, 'agent' | 'skill' | 'parent' | 'command' | 'mode' | 'runner'>,
  traces: TraceEntry[],
  extras?: { models?: string[] },
): UsedInventory {
  const declaredAgents: string[] = [];
  const declaredSkills: string[] = [];
  const declaredCommands: string[] = [];
  const declaredModels: string[] = [];

  if (spec.agent) declaredAgents.push(spec.agent);
  if (spec.parent) declaredAgents.push(spec.parent);
  if (spec.skill) declaredSkills.push(spec.skill);
  if (spec.command) declaredCommands.push(spec.command);
  const declaredModel = cleanModel(spec.runner?.model);
  if (declaredModel) declaredModels.push(declaredModel);
  for (const extra of extras?.models ?? []) {
    const cleaned = cleanModel(extra);
    if (cleaned) declaredModels.push(cleaned);
  }

  const report = buildInvocationReport(traces, spec.agent ?? spec.parent ?? '', [], [], []);
  const traceAgents: string[] = [];
  const traceModels: string[] = [];
  for (const entry of traces) {
    if (entry.agent) traceAgents.push(entry.agent);
    if (entry.type === 'model_call') {
      const model = cleanModel(entry.model) ?? cleanModel(entry.name);
      if (model) traceModels.push(model);
    }
  }

  return {
    agents: mergeStringLists(declaredAgents, report.subagentsCalled, traceAgents),
    skills: mergeStringLists(declaredSkills, report.skillsLoaded),
    commands: mergeStringLists(declaredCommands, report.commandsLoaded),
    models: mergeStringLists(declaredModels, traceModels),
  };
}
