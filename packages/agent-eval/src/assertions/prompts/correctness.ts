import { evidenceBlocks, type TrajectoryPromptInput } from './shared.js';

/**
 * After openevals CORRECTNESS_PROMPT (MIT): is the final output correct given what
 * the agent actually did (file contents written, results returned by subagents)?
 */
export function correctnessPrompt(input: TrajectoryPromptInput): string {
  return `You are an expert data labeler evaluating the correctness of an AI coding agent's result.

<Rubric>
A correct response:
- Provides accurate and complete information for the task
- Is consistent with the evidence in the trajectory (tool outputs, subagent results, written files)
- Contains no factual errors, fabricated results or unsupported claims
- Addresses all parts of the request
- Is logically consistent

When scoring, you should penalize:
- Claims of work that the trajectory does not show (e.g. "I updated the file" without a write step)
- Results that contradict tool or subagent outputs
- Incomplete or partial answers
- Misleading or ambiguous statements

Spec-specific expectations:
${input.rubric}
</Rubric>

${evidenceBlocks(input)}`;
}
