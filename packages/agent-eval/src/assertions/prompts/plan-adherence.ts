import { evidenceBlocks, type TrajectoryPromptInput } from './shared.js';

/**
 * After openevals PLAN_ADHERENCE_PROMPT (MIT): did the agent follow the plan it (or
 * the spec) laid out — the reference steps — rather than improvising or skipping?
 */
export function planAdherencePrompt(input: TrajectoryPromptInput): string {
  return `You are an expert data labeler evaluating whether an AI coding agent adhered to its plan.

<Rubric>
A trajectory that adheres to the plan:
- Executes the planned steps in a sensible order
- Does not skip steps that the plan or rubric marks as required (checkpoints, validations, delegations)
- Does not add steps that contradict the plan (e.g. doing work itself that must be delegated)
- Reports deviations explicitly instead of silently changing course

The plan is the reference trajectory below (when present) together with the rubric.

Spec-specific expectations:
${input.rubric}
</Rubric>

${evidenceBlocks(input)}`;
}
