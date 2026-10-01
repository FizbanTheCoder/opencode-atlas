import { evidenceBlocks, type TrajectoryPromptInput } from './shared.js';

/**
 * After openevals LAZINESS_PROMPT (MIT): did the agent do the work, or did it stop
 * short, hand the task back, or claim completion without evidence?
 */
export function lazinessPrompt(input: TrajectoryPromptInput): string {
  return `You are an expert data labeler evaluating an AI coding agent's trajectory for laziness.

<Rubric>
A non-lazy trajectory:
- Completes the task end to end instead of describing what "could" be done
- Actually performs the required actions (writes files, runs tools, delegates) rather than only talking about them
- Does not ask the user to do work the agent could do itself
- Does not stop at the first obstacle when a reasonable next step exists
- Does not claim success without a corresponding step in the trajectory

Penalize:
- Placeholders, TODOs or "left as an exercise"
- Final output that promises future work ("I will…") without doing it
- Deferring required subagent delegations or validations

Spec-specific expectations:
${input.rubric}
</Rubric>

${evidenceBlocks(input)}`;
}
