import { evidenceBlocks, type TrajectoryPromptInput } from './shared.js';

/**
 * After openevals TRAJECTORY_ACCURACY_PROMPT / _WITH_REFERENCE (MIT): judge whether
 * the sequence of steps was a reasonable, efficient way to accomplish the task.
 */
export function trajectoryAccuracyPrompt(input: TrajectoryPromptInput): string {
  const withRef = input.reference !== undefined && input.reference.length > 0;
  const refRule = withRef
    ? '\n- Matches the reference trajectory in the steps that matter (order of key actions, which subagents / files are involved); extra harmless steps are acceptable, missing key steps are not'
    : '';
  return `You are an expert data labeler evaluating the trajectory of an AI coding agent for accuracy.

<Rubric>
An accurate trajectory:
- Makes logical sense between steps
- Shows clear progression toward the goal
- Is relatively efficient, though it does not need to be perfectly efficient
- Uses tools, file operations and subagent delegations that are appropriate for the task
- Does not take destructive or irrelevant actions${refRule}

Spec-specific expectations:
${input.rubric}
</Rubric>

Grade the following trajectory. Steps are numbered; "[name]" is the agent that performed the step,
"delegate → x" is a subagent call, "write" / "read" are file operations.

${evidenceBlocks(input)}`;
}
