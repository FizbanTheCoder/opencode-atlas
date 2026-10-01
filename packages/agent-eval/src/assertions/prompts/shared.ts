/** Inputs every trajectory prompt receives. */
export interface TrajectoryPromptInput {
  /** Transcript rendered by `renderTrajectory`. */
  transcript: string;
  /** Final agent output. */
  output: string;
  /** Spec rubric (what a good trajectory looks like for this test). */
  rubric: string;
  /** Optional expected steps, in order. */
  reference?: string[];
}

export type TrajectoryPromptBuilder = (input: TrajectoryPromptInput) => string;

/** Verdict schema shared by every prompt; parsed by `extractJson`. */
export const VERDICT_SCHEMA = `Respond with ONLY a JSON object (no prose before or after) matching:
{
  "score": number,        // 0.0 (worst) … 1.0 (best)
  "pass": boolean,        // your overall verdict against the rubric
  "reason": string,       // 1-3 sentences; cite step numbers from the trajectory
  "violations": string[]  // each concrete problem on its own line, empty when none
}`;

/** `<reference_trajectory>` block, or an empty string when the spec gives no reference. */
export function referenceBlock(reference?: string[]): string {
  if (!reference || reference.length === 0) return '';
  const steps = reference.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return `\n<reference_trajectory>\n${steps}\n</reference_trajectory>\n`;
}

/** The three blocks every prompt ends with. */
export function evidenceBlocks(input: TrajectoryPromptInput): string {
  return `<trajectory>
${input.transcript}
</trajectory>
${referenceBlock(input.reference)}
<final_output>
${input.output}
</final_output>

${VERDICT_SCHEMA}`;
}
