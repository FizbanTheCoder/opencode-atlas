import type { AssertionResult } from '../types.js';
import { extractJson, type Judge } from './judge.js';

export interface LlmJudgeOptions {
  /** Optional per-assertion model override (e.g. `opencode/gpt-5.5`). */
  model?: string;
  /** The judge used to call the model. When absent, the assertion fails clearly. */
  judge?: Judge;
}

/** Build the grading prompt for the LLM judge. */
export function buildJudgePrompt(output: string, rubric: string): string {
  return `You are a strict evaluation judge. Grade the AGENT OUTPUT against the RUBRIC.

<rubric>
${rubric}
</rubric>

<agent_output>
${output}
</agent_output>

Respond with ONLY a JSON object (no prose, no code fences) matching:
{"pass": boolean, "score": number, "reason": string}

- "pass" is true ONLY if the output satisfies the rubric.
- "score" is your confidence from 0 to 1.
- "reason" is a short justification.`;
}

interface JudgeVerdict {
  pass?: boolean;
  score?: number;
  reason?: string;
}

/**
 * Assert output quality using an LLM judge.
 *
 * Sends the output + rubric to the judge model and expects a JSON verdict.
 * Passes when the verdict's `pass` is true (falling back to `score >= 0.5`).
 * Fails clearly when no judge is configured or the response can't be parsed.
 */
export async function assertLlmJudge(
  output: string,
  rubric: string,
  opts: LlmJudgeOptions = {},
): Promise<AssertionResult> {
  const { model, judge } = opts;

  if (!judge) {
    return {
      type: 'llm-judge',
      expected: rubric,
      actual: undefined,
      passed: false,
      message: 'llm-judge requires an OpenCode judge (set runner.type: opencode and start `opencode serve`)',
    };
  }

  let raw: string;
  try {
    raw = await judge.evaluate(buildJudgePrompt(output, rubric), { model });
  } catch (err) {
    return {
      type: 'llm-judge',
      expected: rubric,
      actual: undefined,
      passed: false,
      message: `llm-judge call failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = extractJson(raw) as JudgeVerdict | null;
  if (!parsed || (parsed.pass === undefined && parsed.score === undefined)) {
    return {
      type: 'llm-judge',
      expected: rubric,
      actual: raw.slice(0, 300),
      passed: false,
      message: `llm-judge could not parse a JSON verdict from the model response`,
    };
  }

  const passed = parsed.pass ?? (typeof parsed.score === 'number' && parsed.score >= 0.5);
  return {
    type: 'llm-judge',
    expected: rubric,
    actual: parsed.reason ?? (parsed.score != null ? `score=${parsed.score}` : undefined),
    passed,
    message: passed
      ? undefined
      : `llm-judge failed${parsed.reason ? `: ${parsed.reason}` : ''}`,
  };
}
