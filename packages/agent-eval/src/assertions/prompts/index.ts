import type { TrajectoryCriteria } from '../../types.js';
import { trajectoryAccuracyPrompt } from './trajectory-accuracy.js';
import { correctnessPrompt } from './correctness.js';
import { planAdherencePrompt } from './plan-adherence.js';
import { lazinessPrompt } from './laziness.js';
import type { TrajectoryPromptBuilder } from './shared.js';

export { VERDICT_SCHEMA, referenceBlock, type TrajectoryPromptInput, type TrajectoryPromptBuilder } from './shared.js';

/**
 * Prompt families modelled on openevals (MIT): TRAJECTORY_ACCURACY_PROMPT(_WITH_REFERENCE),
 * CORRECTNESS_PROMPT, PLAN_ADHERENCE_PROMPT and LAZINESS_PROMPT — rewritten for agent-eval's
 * flat CLI trace (tools, file reads/writes, delegations) and its own judge (no LangChain).
 */
export const TRAJECTORY_PROMPTS: Record<TrajectoryCriteria, TrajectoryPromptBuilder> = {
  accuracy: trajectoryAccuracyPrompt,
  correctness: correctnessPrompt,
  'plan-adherence': planAdherencePrompt,
  laziness: lazinessPrompt,
};

export const DEFAULT_CRITERIA: TrajectoryCriteria = 'accuracy';
